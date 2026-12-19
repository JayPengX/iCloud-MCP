import { decodeWords, parseMime } from './mime.js';
import { rawText } from './util.js';

// ---------- modified UTF-7 (RFC 3501 mailbox names) ----------

export function mutf7Decode(name) {
  return String(name).replace(/&([^-]*)-/g, (_, b64) => {
    if (b64 === '') return '&';
    let s = b64.replace(/,/g, '/');
    while (s.length % 4) s += '=';
    let bin;
    try {
      bin = atob(s);
    } catch {
      return '&' + b64 + '-';
    }
    let out = '';
    for (let i = 0; i + 1 < bin.length; i += 2) out += String.fromCharCode((bin.charCodeAt(i) << 8) | bin.charCodeAt(i + 1));
    return out;
  });
}

export function mutf7Encode(str) {
  let out = '';
  let buf = [];
  const flush = () => {
    if (!buf.length) return;
    let bin = '';
    for (const code of buf) bin += String.fromCharCode(code >> 8, code & 0xff);
    out += '&' + btoa(bin).replace(/=+$/, '').replace(/\//g, ',') + '-';
    buf = [];
  };
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0x20 && code <= 0x7e) {
      flush();
      out += code === 0x26 ? '&-' : str[i];
    } else {
      buf.push(code);
    }
  }
  flush();
  return out;
}

// ---------- headers and envelopes ----------

export function headerText(raw) {
  if (raw == null) return '';
  const text = rawText(raw);
  try {
    return decodeWords(text).trim();
  } catch {
    return text.trim();
  }
}

function addresses(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const a of list) {
    if (!Array.isArray(a)) continue;
    const [name, , mailbox, host] = a;
    if (mailbox == null && host == null) continue; // group markers
    const address = host ? `${rawText(mailbox)}@${rawText(host)}` : rawText(mailbox);
    const n = headerText(name);
    out.push(n ? { name: n, address } : { address });
  }
  return out;
}

export function formatAddress(a) {
  return a.name ? `${a.name} <${a.address}>` : a.address;
}

export function envelope(env) {
  if (!Array.isArray(env)) return {};
  const [date, subject, from, sender, replyTo, to, cc, , inReplyTo, messageId] = env;
  return {
    date: date ? rawText(date) : null,
    subject: headerText(subject),
    from: addresses(from),
    sender: addresses(sender),
    reply_to: addresses(replyTo),
    to: addresses(to),
    cc: addresses(cc),
    in_reply_to: inReplyTo ? rawText(inReplyTo) : null,
    message_id: messageId ? rawText(messageId) : null,
  };
}

// ---------- dates ----------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function imapDate(input) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(input || ''));
  if (!m) throw new Error(`Dates must look like 2026-12-31, got "${input}"`);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) throw new Error(`"${input}" is not a real date`);
  return `${day}-${MONTHS[month - 1]}-${m[1]}`;
}

// "17-Jul-1996 02:44:25 -0700" -> ISO 8601
export function internalDate(s) {
  const m = /^\s*(\d{1,2})-(\w{3})-(\d{4}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})/.exec(String(s || ''));
  if (!m) return s || null;
  const month = MONTHS.findIndex((x) => x.toLowerCase() === m[2].toLowerCase());
  const utc = Date.UTC(Number(m[3]), month, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6]));
  const offset = (m[7] === '-' ? -1 : 1) * (Number(m[8]) * 60 + Number(m[9]));
  return new Date(utc - offset * 60000).toISOString();
}

// ---------- bodies ----------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', middot: '·', bull: '•', zwnj: '' };

export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try {
        return String.fromCodePoint(code);
      } catch {
        return all;
      }
    }
    const v = ENTITIES[e.toLowerCase()];
    return v === undefined ? all : v;
  });
}

export function htmlToText(html) {
  let s = String(html || '');
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/<(script|style|head|title|svg)[\s\S]*?<\/\1\s*>/gi, '');
  s = s.replace(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (all, href, inner) => {
    const text = inner.replace(/<[^>]+>/g, '').trim();
    if (!text) return '';
    if (/^(mailto:|#)/i.test(href) || text === href) return text;
    return `${text} (${href})`;
  });
  s = s.replace(/<(br|hr)\b[^>]*>/gi, '\n');
  s = s.replace(/<li\b[^>]*>/gi, '\n• ');
  s = s.replace(/<\/(p|div|tr|li|h[1-6]|table|blockquote|section|article|ul|ol)\s*>/gi, '\n');
  s = s.replace(/<\/(td|th)\s*>/gi, '\t');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s);
  s = s.replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

export async function parseMessage(rawBinary) {
  const parsed = parseMime(rawBinary);
  let body = (parsed.text || '').trim();
  let format = 'text';
  if (!body && parsed.html) {
    body = htmlToText(parsed.html);
    format = 'html converted to text';
  }
  return { body, format, attachments: parsed.attachments, hasHtml: !!parsed.html, html: parsed.html };
}
