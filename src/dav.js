// A small WebDAV client for iCloud CalDAV and CardDAV, signed in with the
// app-specific password. iCloud moves each account to its own host (p01-...),
// so redirects are followed by hand to keep the Authorization header.
import { find, multistatus, textOf } from './xml.js';
import { sha256, b64url } from './util.js';

export class DavError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export const DAV_NS = 'xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:card="urn:ietf:params:xml:ns:carddav" xmlns:cs="http://calendarserver.org/ns/" xmlns:ic="http://apple.com/ns/ical/"';

export class Dav {
  constructor({ base, user, pass, fetchImpl, kv, kind }) {
    this.base = base;
    this.user = user;
    this.auth = 'Basic ' + btoa(unescape(encodeURIComponent(`${user}:${pass}`)));
    this.fetch = fetchImpl || ((...a) => fetch(...a));
    this.kv = kv;
    this.kind = kind;
  }

  async request(method, url, { depth, body, headers = {}, ok = [200, 201, 204, 207] } = {}) {
    let target = new URL(url, this.base).toString();
    for (let hop = 0; hop < 4; hop++) {
      const h = { authorization: this.auth, ...headers };
      if (depth !== undefined) h.depth = String(depth);
      if (body !== undefined && !h['content-type']) h['content-type'] = 'application/xml; charset=utf-8';
      const res = await this.fetch(target, { method, headers: h, body, redirect: 'manual' });
      if ([301, 302, 307, 308].includes(res.status) && res.headers.get('location')) {
        const next = new URL(res.headers.get('location'), target);
        if (!/\.icloud\.com$/i.test(next.hostname) && !new URL(this.base).hostname.endsWith(next.hostname)) {
          throw new DavError(`iCloud sent the request to an unexpected host (${next.hostname})`, res.status);
        }
        target = next.toString();
        continue;
      }
      if (res.status === 401) throw new DavError('iCloud refused the sign-in. Check ICLOUD_USERNAME and ICLOUD_APP_PASSWORD.', 401);
      if (!ok.includes(res.status)) {
        const text = (await res.text()).slice(0, 200).replace(/\s+/g, ' ');
        throw new DavError(`iCloud answered ${res.status} to ${method}${text ? `: ${text}` : ''}`, res.status);
      }
      return { status: res.status, url: target, etag: res.headers.get('etag'), text: await res.text() };
    }
    throw new DavError('Too many redirects from iCloud', 310);
  }

  async propfind(url, props, depth = 0) {
    const body = `<?xml version="1.0" encoding="utf-8"?><d:propfind ${DAV_NS}><d:prop>${props}</d:prop></d:propfind>`;
    const r = await this.request('PROPFIND', url, { depth, body });
    return { url: r.url, items: multistatus(r.text) };
  }

  async report(url, body, depth = 1) {
    const r = await this.request('REPORT', url, { depth, body: `<?xml version="1.0" encoding="utf-8"?>${body}` });
    return { url: r.url, items: multistatus(r.text) };
  }

  // The collection that holds this account's calendars or address books.
  async home() {
    if (this._home) return this._home;
    const cacheKey = this.kv ? `dav:home:${this.kind}:${b64url(await sha256(this.user)).slice(0, 16)}` : null;
    if (cacheKey) {
      const hit = await this.kv.get(cacheKey);
      if (hit) return (this._home = hit);
    }
    const p = await this.propfind('/', '<d:current-user-principal/>', 0);
    const principal = textOf(find(p.items[0]?.props['current-user-principal'], 'href'));
    if (!principal) throw new DavError('iCloud did not say where this account lives', 0);
    const homeProp = this.kind === 'caldav' ? 'c:calendar-home-set' : 'card:addressbook-home-set';
    const h = await this.propfind(new URL(principal, p.url).toString(), `<${homeProp}/>`, 0);
    const local = homeProp.split(':')[1];
    const href = textOf(find(h.items[0]?.props[local], 'href'));
    if (!href) throw new DavError(`iCloud did not give a ${this.kind === 'caldav' ? 'calendar' : 'contacts'} home`, 0);
    this._home = new URL(href, h.url).toString();
    if (cacheKey) await this.kv.put(cacheKey, this._home, { expirationTtl: 24 * 3600 });
    return this._home;
  }

  abs(href, from) {
    return new URL(href, from || this._home || this.base).toString();
  }
}
