// A fake iCloud CalDAV/CardDAV server behind a fetch() function.
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function fakeDav({ kind = 'caldav', store = new Map(), log = [], collections, etagMode = 'normal', beforeWrite } = {}) {
  const host = kind === 'caldav' ? 'https://p01-caldav.icloud.com' : 'https://p01-contacts.icloud.com';
  const entry = kind === 'caldav' ? 'https://caldav.icloud.com' : 'https://contacts.icloud.com';
  const home = kind === 'caldav' ? '/123/calendars/' : '/123/carddavhome/';
  const cols =
    collections ||
    (kind === 'caldav'
      ? [
          { href: `${home}home/`, name: '個人', comps: ['VEVENT'] },
          { href: `${home}work/`, name: 'Work', comps: ['VEVENT'], readOnly: true },
          { href: `${home}tasks/`, name: 'Reminders', comps: ['VTODO'] },
        ]
      : [{ href: `${home}card/`, name: 'card' }]);
  let etagN = 1;
  const ms = (items) =>
    `<?xml version="1.0"?><multistatus xmlns="DAV:">${items
      .map((i) => `<response><href>${esc(i.href)}</href><propstat><prop>${i.props}</prop><status>HTTP/1.1 200 OK</status></propstat></response>`)
      .join('')}</multistatus>`;
  const res = (status, body = '', headers = {}) => new Response(status === 204 ? null : body, { status, headers });
  return async function fetchImpl(url, init) {
    const u = new URL(url);
    const method = init.method;
    const body = init.body ? String(init.body) : '';
    log.push(`${method} ${u.href}`);
    if (init.headers.authorization !== 'Basic ' + btoa('owner@example.com:abcd-efgh-ijkl-mnop')) return res(401);
    if (u.origin === entry && u.pathname === '/' && method === 'PROPFIND') {
      return res(207, ms([{ href: '/', props: `<current-user-principal><href>/123/principal/</href></current-user-principal>` }]));
    }
    if (u.origin === entry && u.pathname === '/123/principal/') return res(301, '', { location: `${host}/123/principal/` });
    if (u.pathname === '/123/principal/' && method === 'PROPFIND') {
      const tag = kind === 'caldav' ? 'calendar-home-set xmlns="urn:ietf:params:xml:ns:caldav"' : 'addressbook-home-set xmlns="urn:ietf:params:xml:ns:carddav"';
      return res(207, ms([{ href: '/123/principal/', props: `<${tag}><href xmlns="DAV:">${host}${home}</href></${tag.split(' ')[0]}>` }]));
    }
    if (u.pathname === home && method === 'PROPFIND') {
      const items = [{ href: home, props: '<resourcetype><collection/></resourcetype>' }];
      for (const c of cols) {
        if (kind === 'caldav') {
          items.push({
            href: c.href,
            props: `<displayname>${esc(c.name)}</displayname><resourcetype><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype><C:supported-calendar-component-set xmlns:C="urn:ietf:params:xml:ns:caldav">${c.comps
              .map((x) => `<C:comp name="${x}"/>`)
              .join('')}</C:supported-calendar-component-set><current-user-privilege-set><privilege><read/></privilege>${c.readOnly ? '' : '<privilege><write/></privilege>'}</current-user-privilege-set>`,
          });
        } else {
          items.push({ href: c.href, props: '<resourcetype><collection/><addressbook xmlns="urn:ietf:params:xml:ns:carddav"/></resourcetype>' });
        }
      }
      items.push({ href: `${home}inbox/`, props: '<resourcetype><collection/><schedule-inbox xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype>' });
      return res(207, ms(items));
    }
    const col = cols.find((c) => u.pathname === c.href);
    if (col && method === 'REPORT') {
      const tag = kind === 'caldav' ? 'calendar-data' : 'address-data';
      const ns = kind === 'caldav' ? 'urn:ietf:params:xml:ns:caldav' : 'urn:ietf:params:xml:ns:carddav';
      const wantTodo = body.includes('name="VTODO"');
      const items = [...store.entries()]
        .filter(([href, o]) => href.startsWith(col.href) && (kind !== 'caldav' || o.data.includes(wantTodo ? 'BEGIN:VTODO' : 'BEGIN:VEVENT')))
        .map(([href, o]) => ({ href, props: `<getetag>${o.etag}</getetag><X:${tag} xmlns:X="${ns}">${esc(o.data)}</X:${tag}>` }));
      return res(207, ms(items));
    }
    let obj = store.get(u.pathname);
    if (method === 'PROPFIND' && obj) return res(207, ms([{ href: u.pathname, props: `<getetag>${obj.etag}</getetag>` }]));
    if (method === 'GET') {
      if (!obj) return res(404);
      const shown = etagMode === 'weak' ? `W/${obj.etag}` : etagMode === 'stale' ? '"stale"' : etagMode === 'bare' ? obj.etag.replace(/"/g, '') : obj.etag;
      return res(200, obj.data, { etag: shown });
    }
    if ((method === 'PUT' || method === 'DELETE') && beforeWrite) {
      beforeWrite(u.pathname, store);
      obj = store.get(u.pathname);
    }
    const ifMatch = init.headers['if-match'];
    const matchFails = ifMatch && (etagMode === 'never' || !obj || ifMatch !== obj.etag);
    if (method === 'PUT') {
      if (init.headers['if-none-match'] === '*' && obj) return res(412);
      if (matchFails) return res(412);
      const etag = `"e${etagN++}"`;
      store.set(u.pathname, { data: body, etag });
      return res(obj ? 204 : 201, '', { etag });
    }
    if (method === 'DELETE') {
      if (!obj) return res(404);
      if (matchFails) return res(412);
      store.delete(u.pathname);
      return res(204);
    }
    return res(404);
  };
}
