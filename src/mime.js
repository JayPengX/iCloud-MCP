// A small MIME reader: enough to pull the text, the HTML and the attachment list
// out of a message. Input and part bodies are binary strings (one char per byte).
import { latin1Bytes } from './util.js';

export function decodeCharset(binary, charset) {
  const bytes = latin1Bytes(binary);
  let label = String(charset || 'utf-8').trim().toLowerCase();
  if (label === 'us-ascii' || label === 'ascii') label = 'utf-8';
  if (label === 'ks_c_5601-1987') label = 'euc-kr';
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

function decodeQ(s, underscoreIsSpace) {
  if (underscoreIsSpace) s = s.replace(/_/g, ' ');
  return s.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function decodeB64(s) {
  const clean = s.replace(/[^A-Za-z0-9+/]/g, '');
  const usable = clean.slice(0, clean.length - (clean.length % 4 === 1 ? 1 : 0));
  try {
    return atob(usable + '='.repeat((4 - (usable.length % 4)) % 4));
  } catch {
    return '';
  }
}

// RFC 2047 encoded words; neighbouring words in the same charset are joined first.
export function decodeWords(str) {
  const s = String(str || '').replace(/(\?=)\s+(=\?)/g, '$1$2');
  return s.replace(/=\?([^?*]+)(?:\*[^?]*)?\?([BbQq])\?([^?]*)\?=/g, (all, cs, enc, text) => {
    const bin = enc.toUpperCase() === 'B' ? decodeB64(text) : decodeQ(text, true);
    return decodeCharset(bin, cs);
  });
}

export function splitMessage(raw) {
  const m = /\r?\n\r?\n/.exec(raw);
  if (!m) return { head: raw, body: '' };
  return { head: raw.slice(0, m.index), body: raw.slice(m.index + m[0].length) };
}

export function parseHeaders(head) {
  const out = {};
  const unfolded = head.replace(/\r?\n[ \t]+/g, ' ');
  for (const line of unfolded.split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    const name = line.slice(0, i).trim().toLowerCase();
    (out[name] ||= []).push(line.slice(i + 1).trim());
  }
  return out;
}

// "text/plain; charset=utf-8; name*=UTF-8''%E5%A0%B1.pdf" -> { value, params }
export function parseParams(header) {
  const s = String(header || '');
  const parts = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"' && s[i - 1] !== '\\') quoted = !quoted;
    if (c === ';' && !quoted) {
      parts.push(cur);
      cur = '';
    } else cur += c;
  }
  parts.push(cur);
  const value = parts.shift().trim().toLowerCase();
  const raw = {};
  for (const p of parts) {
    const i = p.indexOf('=');
    if (i < 0) continue;
    const key = p.slice(0, i).trim().toLowerCase();
    let v = p.slice(i + 1).trim();
    if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1).replace(/\\(.)/g, '$1');
    raw[key] = v;
  }
  const params = {};
  const continued = {};
  for (const [key, v] of Object.entries(raw)) {
    const m = /^([^*]+)(?:\*(\d+))?(\*)?$/.exec(key);
    if (!m) continue;
    const [, name, index, star] = m;
    if (index === undefined && !star) {
      params[name] ??= v;
      continue;
    }
    (continued[name] ||= []).push({ index: Number(index || 0), v, star: !!star });
  }
  for (const [name, list] of Object.entries(continued)) {
    list.sort((a, b) => a.index - b.index);
    let charset = 'utf-8';
    let bin = '';
    list.forEach((piece, n) => {
      let v = piece.v;
      if (piece.star) {
        if (n === 0) {
          const m = /^([^']*)'[^']*'(.*)$/.exec(v);
          if (m) {
            charset = m[1] || charset;
            v = m[2];
          }
        }
        v = v.replace(/%([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
      }
      bin += v;
    });
    params[name] = decodeCharset(bin, charset);
  }
  return { value, params };
}

function decodeTransfer(body, encoding) {
  const enc = String(encoding || '').trim().toLowerCase();
  if (enc === 'base64') return decodeB64(body);
  if (enc === 'quoted-printable') return decodeQ(body, false);
  return body;
}

function encodedSize(body, encoding) {
  const enc = String(encoding || '').trim().toLowerCase();
  if (enc === 'base64') return Math.floor((body.replace(/[^A-Za-z0-9+/]/g, '').length * 3) / 4);
  return body.length;
}

function partName(headers, type, disposition) {
  const name = disposition.params.filename || type.params.name;
  return name ? decodeWords(name) : null;
}

export function parseMime(raw, depth = 0) {
  const result = { text: [], html: [], attachments: [] };
  walk(raw, result, depth, false);
  return {
    text: result.text.join('\n\n'),
    html: result.html.join('\n'),
    attachments: result.attachments,
  };
}

function walk(raw, result, depth, inAlternative) {
  const { head, body } = splitMessage(raw);
  const headers = parseHeaders(head);
  const type = parseParams(headers['content-type']?.[0] || 'text/plain');
  const disposition = parseParams(headers['content-disposition']?.[0] || '');
  const encoding = headers['content-transfer-encoding']?.[0];
  const filename = partName(headers, type, disposition);

  if (type.value.startsWith('multipart/') && type.params.boundary && depth < 20) {
    const parts = splitMultipart(body, type.params.boundary);
    if (type.value === 'multipart/alternative') {
      // Keep the plain part when there is one, and the HTML part too as a fallback.
      for (const p of parts) walk(p, result, depth + 1, true);
    } else {
      for (const p of parts) walk(p, result, depth + 1, inAlternative);
    }
    return;
  }

  const isAttachment = disposition.value === 'attachment' || (!!filename && !type.value.startsWith('text/'));
  if (!isAttachment && (type.value === 'text/plain' || type.value === 'text/html')) {
    const text = decodeCharset(decodeTransfer(body, encoding), type.params.charset);
    (type.value === 'text/plain' ? result.text : result.html).push(text.replace(/\r\n/g, '\n').trim());
    return;
  }
  if (type.value.startsWith('multipart/')) return;
  const att = {
    index: result.attachments.length + 1,
    filename,
    mime_type: type.value || null,
    size: encodedSize(body, encoding),
    inline: disposition.value === 'inline' || undefined,
  };
  // The decoded bytes, read only when asked for (as a binary string).
  Object.defineProperty(att, 'content', { enumerable: false, get: () => decodeTransfer(body, encoding) });
  Object.defineProperty(att, 'charset', { enumerable: false, value: type.params.charset });
  result.attachments.push(att);
}

function splitMultipart(body, boundary) {
  const parts = [];
  const delim = '--' + boundary;
  let pos = body.indexOf(delim);
  if (pos < 0) return parts;
  for (;;) {
    let start = pos + delim.length;
    if (body.startsWith('--', start)) break;
    const eol = body.indexOf('\n', start);
    if (eol < 0) break;
    start = eol + 1;
    let next = body.indexOf('\n' + delim, start);
    if (next < 0) {
      parts.push(body.slice(start));
      break;
    }
    let end = next;
    if (body[end - 1] === '\r') end--;
    parts.push(body.slice(start, end));
    pos = next + 1;
  }
  return parts;
}
