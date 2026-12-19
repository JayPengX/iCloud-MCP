// A small IMAP4rev1 client for one request's worth of work over a TLS socket.
// Everything read from the server is kept as a binary string (one char per byte)
// so literals and 8-bit text survive unchanged until they are decoded.
import { latin1, te, withTimeout } from './util.js';

export class ImapError extends Error {
  constructor(message, kind = 'imap') {
    super(message);
    this.kind = kind;
  }
}

class ByteQueue {
  constructor() {
    this.buf = new Uint8Array(64 * 1024);
    this.start = 0;
    this.end = 0;
  }
  get length() {
    return this.end - this.start;
  }
  push(chunk) {
    if (this.end + chunk.length > this.buf.length) {
      const need = this.length + chunk.length;
      let cap = this.buf.length;
      while (cap < need) cap *= 2;
      const next = cap === this.buf.length ? this.buf : new Uint8Array(cap);
      if (next === this.buf) this.buf.copyWithin(0, this.start, this.end);
      else next.set(this.buf.subarray(this.start, this.end));
      this.buf = next;
      this.end = this.length;
      this.start = 0;
    }
    this.buf.set(chunk, this.end);
    this.end += chunk.length;
  }
  indexOfCRLF(from) {
    for (let i = this.start + from; i < this.end - 1; i++) {
      if (this.buf[i] === 13 && this.buf[i + 1] === 10) return i - this.start;
    }
    return -1;
  }
  // The returned view is only valid until the next push.
  take(n) {
    const out = this.buf.subarray(this.start, this.start + n);
    this.start += n;
    return out;
  }
}

// ---------- parsing ----------

const ATOM_END = new Set([' ', '(', ')', '\r', '\n']);

export function parseValue(s, i) {
  const c = s[i];
  if (c === '(') {
    i++;
    const arr = [];
    for (;;) {
      while (s[i] === ' ') i++;
      if (i >= s.length) return [arr, i];
      if (s[i] === ')') return [arr, i + 1];
      const [v, j] = parseValue(s, i);
      arr.push(v);
      i = j;
    }
  }
  if (c === '"') {
    let out = '';
    i++;
    while (i < s.length && s[i] !== '"') {
      if (s[i] === '\\') i++;
      out += s[i];
      i++;
    }
    return [out, i + 1];
  }
  if (c === '{') {
    const m = /^\{(\d+)\+?\}\r\n/.exec(s.slice(i, i + 24));
    if (m) {
      const st = i + m[0].length;
      const n = Number(m[1]);
      return [s.slice(st, st + n), st + n];
    }
  }
  let j = i;
  let depth = 0;
  while (j < s.length) {
    const ch = s[j];
    if (ch === '[') depth++;
    else if (ch === ']') depth = Math.max(0, depth - 1);
    else if (depth === 0 && ATOM_END.has(ch)) break;
    j++;
  }
  const atom = s.slice(i, j);
  return [atom.toUpperCase() === 'NIL' ? null : atom, j];
}

export function parseSeq(s, i = 0) {
  const out = [];
  while (i < s.length) {
    while (s[i] === ' ') i++;
    if (i >= s.length) break;
    const [v, j] = parseValue(s, i);
    out.push(v);
    if (j <= i) break;
    i = j;
  }
  return out;
}

export function fetchMap(list) {
  const map = {};
  for (let i = 0; i + 1 < list.length; i += 2) {
    let key = String(list[i]).toUpperCase();
    if (key.startsWith('BODY[') || key.startsWith('BINARY[')) key = key.replace(/<\d+>$/, '');
    map[key] = list[i + 1];
  }
  return map;
}

export function astring(str) {
  if (/^[\x20-\x7e]*$/.test(str)) return '"' + str.replace(/[\\"]/g, (m) => '\\' + m) + '"';
  return { literal: te.encode(str) };
}

// ---------- client ----------

export class ImapClient {
  constructor(socket, { timeoutMs = 20000, maxLiteral = 32 * 1024 * 1024 } = {}) {
    this.socket = socket;
    this.reader = socket.readable.getReader();
    this.writer = socket.writable.getWriter();
    this.q = new ByteQueue();
    this.n = 0;
    this.caps = new Set();
    this.timeoutMs = timeoutMs;
    this.maxLiteral = maxLiteral;
    this.closed = false;
  }

  async fill() {
    let r;
    try {
      r = await withTimeout(this.reader.read(), this.timeoutMs, 'The mail server took too long to answer');
    } catch (e) {
      this.broken = true;
      throw new ImapError(e?.message || 'Reading from the mail server failed', 'io');
    }
    if (r.done) {
      this.broken = true;
      throw new ImapError('The mail server closed the connection', 'io');
    }
    this.q.push(r.value);
  }

  async readLine() {
    let from = 0;
    for (;;) {
      const i = this.q.indexOfCRLF(from);
      if (i >= 0) {
        const line = latin1(this.q.take(i));
        this.q.take(2);
        return line;
      }
      from = Math.max(0, this.q.length - 1);
      await this.fill();
    }
  }

  async readBytes(n) {
    while (this.q.length < n) await this.fill();
    return latin1(this.q.take(n));
  }

  // One whole server response: a line plus any literals it announces.
  async readResponse() {
    let out = '';
    for (;;) {
      const line = await this.readLine();
      out += line;
      const m = /\{(\d+)\+?\}$/.exec(line);
      if (!m) return out;
      const n = Number(m[1]);
      if (n > this.maxLiteral) throw new ImapError('The message is too large to read here', 'size');
      out += '\r\n' + (await this.readBytes(n));
    }
  }

  async write(bytes) {
    try {
      await withTimeout(this.writer.write(bytes), this.timeoutMs, 'Writing to the mail server timed out');
    } catch (e) {
      this.broken = true;
      throw new ImapError(e?.message || 'Writing to the mail server failed', 'io');
    }
  }

  get literalPlus() {
    return this.caps.has('LITERAL+');
  }

  // parts: strings (sent as they are) or { literal: Uint8Array }.
  async run(parts) {
    const tag = 'A' + String(++this.n).padStart(3, '0');
    const segs = [];
    let cur = tag;
    for (const p of parts) {
      cur += ' ';
      if (typeof p === 'string') {
        cur += p;
      } else {
        const bytes = p.literal;
        if (this.literalPlus) {
          segs.push(te.encode(cur + `{${bytes.length}+}\r\n`), bytes);
        } else {
          segs.push({ sync: te.encode(cur + `{${bytes.length}}\r\n`), bytes });
        }
        cur = '';
      }
    }
    segs.push(te.encode(cur + '\r\n'));

    const untagged = [];
    const finish = (r) => {
      const m = /^\S+ (OK|NO|BAD)\s?([\s\S]*)$/i.exec(r) || [];
      const status = (m[1] || 'BAD').toUpperCase();
      const text = m[2] || '';
      if (status !== 'OK') throw new ImapError(`Mail server said ${status}: ${text.slice(0, 300)}`, status === 'NO' ? 'no' : 'bad');
      return { untagged, text };
    };
    for (const s of segs) {
      if (s instanceof Uint8Array) {
        await this.write(s);
        continue;
      }
      await this.write(s.sync);
      for (;;) {
        const r = await this.readResponse();
        if (r.startsWith('+')) break;
        if (r.startsWith(tag + ' ')) return finish(r);
        untagged.push(r);
      }
      await this.write(s.bytes);
    }
    for (;;) {
      const r = await this.readResponse();
      if (r.startsWith(tag + ' ')) return finish(r);
      if (r.startsWith('+')) continue;
      untagged.push(r);
    }
  }

  takeCaps(text) {
    const m = /\[CAPABILITY ([^\]]*)\]/i.exec(text) || /^\* CAPABILITY (.*)$/i.exec(text);
    if (m) this.caps = new Set(m[1].toUpperCase().split(/\s+/).filter(Boolean));
  }

  async capability() {
    const { untagged } = await this.run(['CAPABILITY']);
    for (const r of untagged) if (/^\* CAPABILITY /i.test(r)) this.takeCaps(r);
    return this.caps;
  }

  async login(user, pass) {
    const r = await this.run(['LOGIN', astring(String(user)), astring(String(pass))]);
    this.takeCaps(r.text);
  }

  async list() {
    const { untagged } = await this.run(['LIST', '""', '"*"']);
    const out = [];
    for (const r of untagged) {
      if (!/^\* LIST /i.test(r)) continue;
      const [, flags, delim, name] = parseSeq(r, 2);
      out.push({ name: String(name ?? ''), delimiter: delim, flags: (flags || []).map(String) });
    }
    return out;
  }

  async status(name) {
    const { untagged } = await this.run(['STATUS', astring(name), '(MESSAGES UNSEEN)']);
    for (const r of untagged) {
      if (!/^\* STATUS /i.test(r)) continue;
      const seq = parseSeq(r, 2);
      const m = fetchMap(seq[2] || []);
      return { messages: Number(m.MESSAGES ?? 0), unseen: Number(m.UNSEEN ?? 0) };
    }
    return null;
  }

  async examine(name) {
    const { untagged } = await this.run(['EXAMINE', astring(name)]);
    let exists = 0;
    for (const r of untagged) {
      const m = /^\* (\d+) EXISTS/i.exec(r);
      if (m) exists = Number(m[1]);
    }
    this.selected = name;
    return { exists };
  }

  async uidSearch(criteria) {
    const needsCharset = criteria.some((c) => typeof c !== 'string');
    const parts = ['UID', 'SEARCH', ...(needsCharset ? ['CHARSET', 'UTF-8'] : []), ...criteria];
    const { untagged } = await this.run(parts);
    const uids = [];
    for (const r of untagged) {
      const m = /^\* SEARCH ?(.*)$/i.exec(r);
      if (m) for (const t of m[1].split(/\s+/)) if (/^\d+$/.test(t)) uids.push(Number(t));
    }
    return uids;
  }

  async uidFetch(uids, items) {
    if (!uids.length) return [];
    const { untagged } = await this.run(['UID', 'FETCH', uids.join(','), items]);
    const out = [];
    for (const r of untagged) {
      if (!/^\* \d+ FETCH /i.test(r)) continue;
      const seq = parseSeq(r, 2);
      out.push(fetchMap(seq[2] || []));
    }
    return out;
  }

  // ---- changes (these need a read-write SELECT) ----

  async select(name) {
    await this.run(['SELECT', astring(name)]);
    this.selected = name;
  }

  async uidStore(uids, op, flags) {
    if (!uids.length) return;
    await this.run(['UID', 'STORE', uids.join(','), `${op}FLAGS.SILENT`, `(${flags.join(' ')})`]);
  }

  async uidMove(uids, dest) {
    if (!uids.length) return;
    if (this.caps.has('MOVE')) {
      await this.run(['UID', 'MOVE', uids.join(','), astring(dest)]);
      return;
    }
    await this.run(['UID', 'COPY', uids.join(','), astring(dest)]);
    await this.uidStore(uids, '+', ['\\Deleted']);
    if (this.caps.has('UIDPLUS')) await this.run(['UID', 'EXPUNGE', uids.join(',')]);
    else await this.run(['EXPUNGE']);
  }

  async append(name, flags, bytes) {
    await this.run(['APPEND', astring(name), `(${flags.join(' ')})`, { literal: bytes }]);
  }

  async logout() {
    if (this.closed) return;
    this.closed = true;
    if (!this.broken) {
      try {
        await withTimeout(this.run(['LOGOUT']), 3000);
      } catch {}
    }
    try {
      await this.socket.close();
    } catch {}
  }
}

// Opens a connection, reads the greeting and signs in.
export async function openImap({ connect, host, port, user, pass, timeoutMs = 20000 }) {
  const socket = connect({ hostname: host, port }, { secureTransport: 'on', allowHalfOpen: false });
  const client = new ImapClient(socket, { timeoutMs });
  try {
    let greeting;
    try {
      greeting = await client.readResponse();
    } catch (e) {
      throw new ImapError(`Could not reach the mail server ${host}:${port} (${e?.message || e})`, 'io');
    }
    if (!/^\* (OK|PREAUTH)/i.test(greeting)) throw new ImapError('The mail server refused the connection', 'io');
    client.takeCaps(greeting);
    if (!client.caps.size) await client.capability();
    const tries = [user];
    // Apple: some clients sign in with only the part before the @, others with the whole address.
    const m = /^([^@]+)@(icloud\.com|me\.com|mac\.com)$/i.exec(user);
    if (m) tries.push(m[1]);
    let lastErr;
    for (const u of tries) {
      try {
        await client.login(u, pass);
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        if (e.kind !== 'no') break;
      }
    }
    if (lastErr) {
      throw new ImapError(
        'iCloud refused the sign-in. Check ICLOUD_USERNAME (your iCloud Mail address) and ICLOUD_APP_PASSWORD (an app-specific password from account.apple.com).',
        'auth',
      );
    }
    if (!client.caps.has('IMAP4REV1') && !client.caps.has('IMAP4REV2')) await client.capability();
    return client;
  } catch (e) {
    try {
      await socket.close();
    } catch {}
    throw e;
  }
}
