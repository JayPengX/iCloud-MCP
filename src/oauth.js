// Owner-only OAuth 2.1 for one person's MCP server.
// The owner signs in with the same iCloud address and app-specific password the
// server itself uses (the ICLOUD_USERNAME and ICLOUD_APP_PASSWORD secrets).
// Tokens are HMAC-signed and stateless. The signing key mixes a random secret
// (made once and kept in KV, or TOKEN_SECRET if set) with the app password:
// nobody can test password guesses offline against a token, because they would
// also need the random secret, and changing either one signs every client out.
// KV (STATE) also holds failed-sign-in counters and used one-time codes.
import { b64url, fromB64url, json, sameBytes, sha256, te, utf8 } from './util.js';
import { approvePage, messagePage } from './pages.js';

export const SCOPE = 'icloud';
const ACCESS_TTL = 60 * 60;
const REFRESH_TTL = 30 * 24 * 60 * 60;
const CODE_TTL = 5 * 60;
const REFRESH_GRACE = 120;
export const MIN_PASSWORD = 12;
const FAILS_PER_NETWORK_HOUR = 10;

// Return addresses of well-known web MCP clients. With STRICT_REDIRECTS=true only these,
// ALLOWED_REDIRECT_URIS, the known app schemes and this computer are accepted.
export const KNOWN_CALLBACKS = [
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
  'https://chatgpt.com/connector_platform_oauth_redirect',
  'https://vscode.dev/redirect',
  'https://insiders.vscode.dev/redirect',
];

// Desktop apps that receive sign-ins on their own URL scheme (RFC 8252 section 7.1).
export const APP_SCHEMES = ['cursor', 'vscode', 'vscode-insiders', 'windsurf', 'kiro', 'zed', 'raycast', 'claude', 'goose'];

// Schemes that are never a sign-in return address: they run code, read files or open other apps' handlers.
const NEVER_SCHEMES = new Set(['javascript', 'data', 'file', 'vbscript', 'about', 'blob', 'filesystem', 'view-source', 'ftp', 'ws', 'wss', 'mailto', 'tel', 'sms', 'intent', 'chrome', 'chrome-extension', 'moz-extension', 'resource', 'jar']);

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

// What kind of place a return address is, or null if it may never be used.
export function redirectKind(uri, env = {}) {
  let u;
  try {
    u = new URL(uri);
  } catch {
    return null;
  }
  if (u.hash || u.username || u.password || /[\s<>"]/.test(uri)) return null;
  const strict = String(env.STRICT_REDIRECTS || '').toLowerCase() === 'true';
  const extra = String(env.ALLOWED_REDIRECT_URIS || '')
    .split(/[\s,]+/)
    .filter(Boolean);
  if (KNOWN_CALLBACKS.includes(uri) || extra.includes(uri)) return 'web';
  const scheme = u.protocol.slice(0, -1).toLowerCase();
  if (scheme === 'http') return LOOPBACK.includes(u.hostname) && env.ALLOW_LOCALHOST !== 'false' ? 'local' : null;
  if (scheme === 'https') return strict || !u.hostname.includes('.') ? null : 'web';
  if (NEVER_SCHEMES.has(scheme)) return null;
  // Private-use schemes: known apps, or reverse-domain names like com.example.app.
  if (APP_SCHEMES.includes(scheme)) return 'app';
  if (!strict && /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$/.test(scheme)) return 'app';
  return null;
}

export function redirectAllowed(uri, env) {
  return redirectKind(uri, env) !== null;
}

// How the sign-in page names where it sends you back to.
export function describeReturn(uri) {
  const u = new URL(uri);
  if (u.protocol === 'https:') return { kind: 'web', label: u.host };
  if (u.protocol === 'http:') return { kind: 'local', label: `an app on this device (${u.host})` };
  return { kind: 'app', label: `the app that opens ${u.protocol}//${u.host || u.pathname.split('/')[0]}` };
}

const now = () => Math.floor(Date.now() / 1000);

export function ownerReady(env) {
  const hasSecret = !!env.STATE || (typeof env.TOKEN_SECRET === 'string' && env.TOKEN_SECRET.length >= 32);
  return hasSecret && !!ownerUser(env) && ownerPassword(env).length >= MIN_PASSWORD;
}

// Apple shows app-specific passwords as abcd-efgh-ijkl-mnop; accept them with or without dashes and spaces.
function normPassword(p) {
  return String(p || '').replace(/[\s-]/g, '').toLowerCase();
}
export function ownerPassword(env) {
  return normPassword(env.ICLOUD_APP_PASSWORD);
}
function ownerUser(env) {
  return String(env.ICLOUD_USERNAME || '').trim().toLowerCase();
}

// The address may be typed with or without @icloud.com (or @me.com, @mac.com).
function sameUser(given, env) {
  const local = (u) => u.replace(/@(icloud\.com|me\.com|mac\.com)$/, '');
  const g = String(given || '').trim().toLowerCase();
  return !!g && local(g) === local(ownerUser(env));
}

// A random secret made on first use. Without it, a token would only be as strong as the password.
async function rootSecret(env) {
  if (typeof env.TOKEN_SECRET === 'string' && env.TOKEN_SECRET.length >= 32) return env.TOKEN_SECRET;
  const KEY = 'signing-secret:v1';
  let v = await env.STATE.get(KEY);
  if (!v) {
    await env.STATE.put(KEY, b64url(crypto.getRandomValues(new Uint8Array(32))));
    // Read back so two first requests at once settle on whichever write won.
    v = await env.STATE.get(KEY);
  }
  if (!v) throw new Error('Could not create the signing secret in KV');
  return v;
}

let keyCache = { source: null, key: null };
async function signingKey(env) {
  const root = await rootSecret(env);
  const source = `${root}\u0000${ownerUser(env)}\u0000${ownerPassword(env)}`;
  if (keyCache.source === source) return keyCache.key;
  const base = await crypto.subtle.importKey('raw', te.encode(root), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const raw = await crypto.subtle.sign('HMAC', base, te.encode(`icloud-mcp signing v3\u0000${ownerUser(env)}\u0000${ownerPassword(env)}`));
  const key = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  keyCache = { source, key };
  return key;
}

export async function seal(env, obj) {
  const body = b64url(te.encode(JSON.stringify(obj)));
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await signingKey(env), te.encode(body)));
  return `${body}.${b64url(sig)}`;
}

export async function unseal(env, token, typ) {
  if (!ownerReady(env) || typeof token !== 'string' || token.length > 4096) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  try {
    const ok = await crypto.subtle.verify('HMAC', await signingKey(env), fromB64url(parts[1]), te.encode(parts[0]));
    if (!ok) return null;
    const obj = JSON.parse(utf8.decode(fromB64url(parts[0])));
    if (obj.typ !== typ) return null;
    if (obj.exp && obj.exp < now()) return null;
    return obj;
  } catch {
    return null;
  }
}

export function metadata(origin) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/authorize`,
    token_endpoint: `${origin}/token`,
    registration_endpoint: `${origin}/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [SCOPE],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

export function resourceMetadata(origin, endpoint = '/mcp') {
  return {
    resource: `${origin}${endpoint}`,
    authorization_servers: [origin],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'iCloud',
  };
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization, accept, mcp-protocol-version, mcp-session-id, last-event-id',
  'access-control-expose-headers': 'www-authenticate, mcp-session-id',
  'access-control-max-age': '86400',
};
export { CORS };

function oauthError(error, description, status = 400) {
  return json({ error, error_description: description }, status, CORS);
}

// ---------- dynamic client registration ----------

// ---------- clients ----------
// An app can identify itself three ways, and all are public clients (no secret):
//  1. dynamic registration: /register hands back a signed client id that carries its return addresses;
//  2. a client ID metadata document: the client id is an https URL serving JSON that lists them;
//  3. a client id typed in by hand: any short plain string, with the return address checked
//     against the same rules as everywhere else.
const MANUAL_ID = /^[A-Za-z0-9._:~-]{1,200}$/;

function cimdUrlOk(id) {
  let u;
  try {
    u = new URL(id);
  } catch {
    return false;
  }
  return u.protocol === 'https:' && u.hostname.includes('.') && u.pathname.length > 1 && !u.hash && !u.username && !u.password;
}

async function fetchClientMetadata(id, env, deps) {
  const key = `cimd:${b64url(await sha256(id))}`;
  const cached = env.STATE && (await env.STATE.get(key));
  if (cached) return JSON.parse(cached);
  const get = deps?.metadataFetch || fetch;
  const host = new URL(id).host;
  let doc;
  try {
    const r = await get(id, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(`status ${r.status}`);
    const text = await r.text();
    if (text.length > 20000) throw new Error('too large');
    doc = JSON.parse(text);
  } catch (e) {
    // The document could not be read (the site may turn away servers). Treat the URL like a
    // typed-in client id: the return address still has to pass the same rules, and the page
    // still shows it, so this is no weaker than any other client.
    console.log(`client metadata for ${host} not read: ${e?.message || e}`);
    return { r: null, n: host, meta: host };
  }
  const uris = Array.isArray(doc?.redirect_uris) ? doc.redirect_uris.map(String).slice(0, 20) : null;
  const client = { r: uris && uris.length ? uris : null, n: String(doc?.client_name || host).slice(0, 80), meta: host };
  if (env.STATE) await env.STATE.put(key, JSON.stringify(client), { expirationTtl: 3600 });
  return client;
}

export async function resolveClient(env, clientId, deps) {
  const id = String(clientId || '');
  if (!id || id.length > 2000) return null;
  if (cimdUrlOk(id)) return fetchClientMetadata(id, env, deps);
  const sealed = await unseal(env, id, 'client');
  if (sealed) return sealed;
  // A signed id that no longer opens (the app password changed) must not fall through to "typed in".
  if (id.includes('.') && id.length > 60) return null;
  if (MANUAL_ID.test(id)) return { r: null, n: id, manual: true };
  return null;
}

// Tokens are for this server only (RFC 8707); a request naming another resource is refused.
export function resourceOk(resource, origin) {
  if (!resource) return true;
  const want = [origin, `${origin}/`, `${origin}/mcp`, `${origin}/sse`];
  return want.includes(String(resource));
}

export async function register(request, env) {
  if (!ownerReady(env)) return oauthError('temporarily_unavailable', 'The owner has not set ICLOUD_USERNAME and ICLOUD_APP_PASSWORD yet', 503);
  let body;
  try {
    body = await request.json();
  } catch {
    return oauthError('invalid_client_metadata', 'Send the client metadata as JSON');
  }
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.map(String) : [];
  if (!uris.length || uris.length > 5) return oauthError('invalid_redirect_uri', 'Give one to five redirect_uris');
  const bad = uris.find((u) => !redirectAllowed(u, env));
  if (bad) return oauthError('invalid_redirect_uri', `This server does not send sign-ins to ${bad}. Use an https address, a loopback address on this device, or an app URL scheme; the owner can also allow it with ALLOWED_REDIRECT_URIS.`);
  const name = String(body.client_name || 'MCP client').slice(0, 80);
  const issued = now();
  const clientId = await seal(env, { typ: 'client', r: uris, n: name, iat: issued });
  return json(
    {
      client_id: clientId,
      client_id_issued_at: issued,
      client_name: name,
      redirect_uris: uris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: SCOPE,
    },
    201,
    CORS,
  );
}

// ---------- authorization ----------

function hourBucket() {
  return Math.floor(Date.now() / 3600000);
}

// Wrong tries are counted per network: one IPv4 address, or one IPv6 /64 (which a
// single person can hold billions of addresses in). There is no shared limit, so a
// stranger guessing from elsewhere can never lock the owner out.
export function networkOf(ip) {
  const s = String(ip || 'unknown').trim().toLowerCase();
  if (!s.includes(':')) return s;
  const [head, tail = ''] = s.split('::');
  const a = head ? head.split(':') : [];
  const b = tail ? tail.split(':') : [];
  const full = s.includes('::') ? [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b] : a;
  return full.slice(0, 4).map((x) => (x || '0').replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

async function failCount(env, net) {
  if (!env.STATE) return 0;
  return Number((await env.STATE.get(`fail:${net}:${hourBucket()}`)) || 0);
}

async function noteFailure(env, net, count) {
  if (!env.STATE) return;
  await env.STATE.put(`fail:${net}:${hourBucket()}`, String(count + 1), { expirationTtl: 7200 });
}

async function readAuthParams(env, params, origin, deps) {
  const p = (k) => (params.get(k) || '').toString();
  const req = {
    response_type: p('response_type'),
    client_id: p('client_id'),
    redirect_uri: p('redirect_uri'),
    code_challenge: p('code_challenge'),
    code_challenge_method: p('code_challenge_method'),
    state: p('state'),
    scope: p('scope'),
    resource: p('resource'),
  };
  const client = await resolveClient(env, req.client_id, deps);
  if (!client) return { fatal: 'This app\'s saved connection to this server is out of date. In the app, disconnect this server (or remove it) and connect again. Nothing on your iCloud account changed.' };
  if (!req.redirect_uri && client.r?.length === 1) req.redirect_uri = client.r[0];
  if (!req.redirect_uri) return { fatal: 'The app did not say where to send you back to.' };
  if ((client.r && !client.r.includes(req.redirect_uri)) || !redirectAllowed(req.redirect_uri, env)) return { fatal: 'The return address does not match the one this app registered, or this server does not send sign-ins there.' };
  // From here on errors go back to the app.
  if (req.response_type !== 'code') return { req, client, error: 'unsupported_response_type' };
  if (req.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(req.code_challenge)) return { req, client, error: 'invalid_request', desc: 'PKCE with S256 is required' };
  if (!resourceOk(req.resource, origin)) return { req, client, error: 'invalid_target', desc: 'Tokens from this server are only for this server' };
  return { req, client };
}

function backToApp(req, params, issuer) {
  const u = new URL(req.redirect_uri);
  for (const [k, v] of Object.entries(params)) if (v) u.searchParams.set(k, v);
  if (req.state) u.searchParams.set('state', req.state);
  if (issuer) u.searchParams.set('iss', issuer); // RFC 9207
  return new Response(null, { status: 302, headers: { location: u.toString(), 'cache-control': 'no-store' } });
}

export async function authorize(request, env, deps) {
  const url = new URL(request.url);
  const origin = env.PUBLIC_ORIGIN || url.origin;
  if (!ownerReady(env)) {
    return messagePage('Not set up yet', 'This server needs its ICLOUD_USERNAME and ICLOUD_APP_PASSWORD secrets and its STATE KV namespace before anyone can connect. See the README.', 503);
  }
  const params = request.method === 'POST' ? await request.formData() : url.searchParams;
  const check = await readAuthParams(env, params, origin, deps);
  if (check.fatal) return messagePage('Cannot connect', check.fatal, 400);
  if (check.error) return backToApp(check.req, { error: check.error, error_description: check.desc }, origin);
  const { req, client } = check;
  const returnTo = describeReturn(req.redirect_uri);

  if (request.method !== 'POST') return approvePage({ req, clientName: client.n, clientSource: client.meta, returnTo, host: url.host });

  if (params.get('decision') === 'deny') return backToApp(req, { error: 'access_denied' }, origin);

  const net = networkOf(request.headers.get('cf-connecting-ip'));
  const count = await failCount(env, net);
  if (count >= FAILS_PER_NETWORK_HOUR) {
    return approvePage({ req, clientName: client.n, clientSource: client.meta, returnTo, host: url.host, error: 'Too many wrong tries from this network. Try again in an hour.', status: 429 });
  }
  const passOk = sameBytes(await sha256(normPassword(params.get('password'))), await sha256(ownerPassword(env)));
  const ok = sameUser(params.get('username'), env) && passOk;
  if (!ok) {
    await noteFailure(env, net, count);
    return approvePage({ req, clientName: client.n, clientSource: client.meta, returnTo, host: url.host, error: 'That address or app-specific password is not right.', status: 401 });
  }
  const code = await seal(env, {
    typ: 'code',
    c: b64url(await sha256(req.client_id)),
    r: req.redirect_uri,
    p: req.code_challenge,
    res: req.resource || undefined,
    j: b64url(crypto.getRandomValues(new Uint8Array(12))),
    exp: now() + CODE_TTL,
  });
  return backToApp(req, { code }, origin);
}

// ---------- token ----------

async function issue(env, clientId) {
  const cid = b64url(await sha256(clientId));
  const access = await seal(env, { typ: 'at', c: cid, s: SCOPE, exp: now() + ACCESS_TTL });
  const refresh = await seal(env, { typ: 'rt', c: cid, j: b64url(crypto.getRandomValues(new Uint8Array(12))), exp: now() + REFRESH_TTL });
  return json({ access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL, refresh_token: refresh, scope: SCOPE }, 200, CORS);
}

export async function token(request, env, deps) {
  if (!ownerReady(env)) return oauthError('temporarily_unavailable', 'The owner has not set ICLOUD_USERNAME and ICLOUD_APP_PASSWORD yet', 503);
  let form;
  try {
    const type = request.headers.get('content-type') || '';
    form = type.includes('application/json') ? new URLSearchParams(await request.json()) : await request.formData();
  } catch {
    return oauthError('invalid_request', 'Send the token request as a form');
  }
  const grant = String(form.get('grant_type') || '');
  // Public clients send client_id in the form; some send it with HTTP Basic auth instead.
  let clientId = String(form.get('client_id') || '');
  const basic = /^Basic\s+(\S+)$/i.exec(request.headers.get('authorization') || '');
  if (!clientId && basic) {
    try {
      clientId = decodeURIComponent(atob(basic[1]).split(':')[0]);
    } catch {}
  }
  const client = await resolveClient(env, clientId, deps);
  if (!client) return oauthError('invalid_client', 'Unknown client; register again', 401);
  const origin = env.PUBLIC_ORIGIN || new URL(request.url).origin;
  if (!resourceOk(form.get('resource'), origin)) return oauthError('invalid_target', 'Tokens from this server are only for this server');
  const cid = b64url(await sha256(clientId));

  if (grant === 'authorization_code') {
    const code = await unseal(env, String(form.get('code') || ''), 'code');
    if (!code || code.c !== cid) return oauthError('invalid_grant', 'The code is wrong or has expired');
    const redirect = String(form.get('redirect_uri') || code.r);
    if (redirect !== code.r) return oauthError('invalid_grant', 'redirect_uri does not match');
    const verifier = String(form.get('code_verifier') || '');
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || b64url(await sha256(verifier)) !== code.p) {
      return oauthError('invalid_grant', 'code_verifier does not match');
    }
    if (env.STATE) {
      const key = `used:${code.j}`;
      if (await env.STATE.get(key)) return oauthError('invalid_grant', 'This code was already used');
      await env.STATE.put(key, '1', { expirationTtl: CODE_TTL * 2 });
    }
    return issue(env, clientId);
  }

  if (grant === 'refresh_token') {
    const rt = await unseal(env, String(form.get('refresh_token') || ''), 'rt');
    if (!rt || rt.c !== cid) return oauthError('invalid_grant', 'The refresh token is wrong or has expired');
    // Refresh tokens rotate: each one works once. A short grace period lets an app that
    // retried a request (or lost the answer) still get through.
    if (env.STATE && rt.j) {
      const key = `rt-used:${rt.j}`;
      const usedAt = Number((await env.STATE.get(key)) || 0);
      if (usedAt && now() - usedAt > REFRESH_GRACE) return oauthError('invalid_grant', 'This refresh token was already used; sign in again');
      if (!usedAt) await env.STATE.put(key, String(now()), { expirationTtl: Math.max(60, rt.exp - now() + 60) });
    }
    return issue(env, clientId);
  }

  return oauthError('unsupported_grant_type', 'Use authorization_code or refresh_token');
}

export async function checkBearer(request, env) {
  const h = request.headers.get('authorization') || '';
  const m = /^Bearer\s+(\S+)$/i.exec(h);
  if (!m) return null;
  // Optional fixed token for tools that can send a header but can't sign in with OAuth.
  const fixed = String(env.API_TOKEN || '');
  if (fixed.length >= 32 && sameBytes(await sha256(m[1]), await sha256(fixed))) return { typ: 'at', c: 'api-token' };
  return unseal(env, m[1], 'at');
}
