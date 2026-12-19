export const te = new TextEncoder();
export const utf8 = new TextDecoder('utf-8');

// Bytes <-> "binary string" (one char per byte). Not TextDecoder('latin1'),
// which is really windows-1252 and changes bytes 0x80-0x9F.
export function latin1(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    out += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  }
  return out;
}

export function latin1Bytes(str) {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

// Raw 8-bit text from the server: UTF-8 when it decodes, else keep the bytes as they are.
export function rawText(str) {
  if (str == null) return '';
  if (!/[\x80-\xff]/.test(str)) return str;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(latin1Bytes(str));
  } catch {
    return str;
  }
}

export function b64url(bytes) {
  return btoa(latin1(bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(str) {
  let s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return latin1Bytes(atob(s));
}

export async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', typeof bytes === 'string' ? te.encode(bytes) : bytes));
}

export function sameBytes(a, b) {
  if (crypto.subtle && typeof crypto.subtle.timingSafeEqual === 'function') {
    return a.length === b.length && crypto.subtle.timingSafeEqual(a, b);
  }
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

export function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message || `Timed out after ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
