import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/app.js';
import { fakeConnect } from './fake-imap.js';
import { b64url, sha256 } from '../src/util.js';

class KV {
  constructor() { this.m = new Map(); }
  async get(k) { return this.m.has(k) ? this.m.get(k) : null; }
  async put(k, v) { this.m.set(k, v); }
}

const ORIGIN = 'https://icloud.example.com';
const CB = 'https://claude.ai/api/mcp/auth_callback';
const base = () => ({
  ICLOUD_USERNAME: 'owner@example.com',
  ICLOUD_APP_PASSWORD: 'abcd-efgh-ijkl-mnop',
  STATE: new KV(),
});
const deps = { connect: fakeConnect() };
const call = (env, path, init = {}) => handle(new Request(ORIGIN + path, init), env, deps);
const form = (o) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o).toString() });

async function signIn(env, { password = env.ICLOUD_APP_PASSWORD, username = env.ICLOUD_USERNAME, redirect = CB } = {}) {
  const reg = await call(env, '/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: [redirect] }) });
  assert.equal(reg.status, 201);
  const { client_id } = await reg.json();
  const verifier = 'v'.repeat(50);
  const challenge = b64url(await sha256(verifier));
  const q = { response_type: 'code', client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'st8', resource: ORIGIN + '/mcp' };
  const page = await call(env, '/authorize?' + new URLSearchParams(q));
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Claude/);
  assert.match(html, /claude\.ai/);
  const res = await call(env, '/authorize', form({ ...q, username, password, decision: 'allow' }));
  return { res, client_id, verifier, redirect };
}

async function tokens(env) {
  const { res, client_id, verifier, redirect } = await signIn(env);
  assert.equal(res.status, 302);
  const loc = new URL(res.headers.get('location'));
  assert.equal(loc.origin + loc.pathname, CB);
  assert.equal(loc.searchParams.get('state'), 'st8');
  const code = loc.searchParams.get('code');
  const t = await call(env, '/token', form({ grant_type: 'authorization_code', code, client_id, redirect_uri: redirect, code_verifier: verifier }));
  assert.equal(t.status, 200);
  const body = await t.json();
  return { ...body, client_id, code, verifier, redirect };
}

const rpc = (env, token, msg) => call(env, '/mcp', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(msg) });

test('discovery documents', async () => {
  const env = base();
  const meta = await (await call(env, '/.well-known/oauth-authorization-server')).json();
  assert.equal(meta.token_endpoint, ORIGIN + '/token');
  assert.deepEqual(meta.code_challenge_methods_supported, ['S256']);
  const pr = await (await call(env, '/.well-known/oauth-protected-resource/mcp')).json();
  assert.equal(pr.resource, ORIGIN + '/mcp');
  const r = await call(env, '/mcp', { method: 'POST', body: '{}' });
  assert.equal(r.status, 401);
  assert.match(r.headers.get('www-authenticate'), /resource_metadata="https:\/\/icloud\.example\.com\/\.well-known\/oauth-protected-resource\/mcp"/);
});

test('full sign-in, MCP calls, refresh', async () => {
  const env = base();
  const t = await tokens(env);
  assert.equal(t.token_type, 'Bearer');

  const init = await (await rpc(env, t.access_token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })).json();
  assert.equal(init.result.protocolVersion, '2025-06-18');
  const n = await rpc(env, t.access_token, { jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(n.status, 202);
  const list = await (await rpc(env, t.access_token, { jsonrpc: '2.0', id: 2, method: 'tools/list' })).json();
  const names = list.result.tools.map((x) => x.name);
  for (const n of ['list_mailboxes', 'search_messages', 'read_message', 'send_message', 'list_events', 'create_event', 'list_reminders', 'search_contacts', 'create_contact']) assert.ok(names.includes(n), n);
  for (const t of list.result.tools) assert.equal(typeof t.annotations.readOnlyHint, 'boolean', t.name);
  const s = await (await rpc(env, t.access_token, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'search_messages', arguments: { unread_only: true } } })).json();
  assert.equal(s.result.structuredContent.messages[0].uid, 102);

  // batch: an error in one call does not break the next
  const b = await (await rpc(env, t.access_token, [
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'read_message', arguments: { uid: 999 } } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'read_message', arguments: { uid: 101 } } },
  ])).json();
  assert.equal(b[0].result.isError, true);
  assert.match(b[1].result.structuredContent.body, /開會/);

  // the code works only once
  const again = await call(env, '/token', form({ grant_type: 'authorization_code', code: t.code, client_id: t.client_id, redirect_uri: t.redirect, code_verifier: t.verifier }));
  assert.equal(again.status, 400);

  const r = await call(env, '/token', form({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: t.client_id }));
  assert.equal(r.status, 200);
  const fresh = await r.json();
  assert.equal((await rpc(env, fresh.access_token, { jsonrpc: '2.0', id: 6, method: 'ping' })).status, 200);

  // a refresh token cannot be used as an access token
  assert.equal((await rpc(env, t.refresh_token, { jsonrpc: '2.0', id: 7, method: 'ping' })).status, 401);

  // a new app-specific password signs everyone out
  env.ICLOUD_APP_PASSWORD = 'wxyz-wxyz-wxyz-wxyz';
  assert.equal((await rpc(env, fresh.access_token, { jsonrpc: '2.0', id: 8, method: 'ping' })).status, 401);
  const r2 = await call(env, '/token', form({ grant_type: 'refresh_token', refresh_token: fresh.refresh_token, client_id: t.client_id }));
  assert.equal(r2.status, 401);
});

test('wrong address or app password is refused and limited', async () => {
  const env = base();
  assert.equal((await signIn(env, { username: 'someone@example.com' })).res.status, 401);
  for (let i = 0; i < 9; i++) {
    const { res } = await signIn(env, { password: 'nope' });
    assert.equal(res.status, 401);
  }
  const { res } = await signIn(env);
  assert.equal(res.status, 429);
});

test('wrong PKCE verifier is refused', async () => {
  const env = base();
  const { res, client_id, redirect } = await signIn(env);
  const code = new URL(res.headers.get('location')).searchParams.get('code');
  const t = await call(env, '/token', form({ grant_type: 'authorization_code', code, client_id, redirect_uri: redirect, code_verifier: 'x'.repeat(50) }));
  assert.equal(t.status, 400);
});

test('return addresses: any MCP client, never dangerous ones', async () => {
  const env = base();
  const reg = (uris, e = env) => call(e, '/register', { method: 'POST', body: JSON.stringify({ redirect_uris: uris, client_name: 'Test' }) });
  for (const uri of [
    'https://chatgpt.com/connector_platform_oauth_redirect',
    'https://vscode.dev/redirect',
    'https://app.example.com/oauth/callback',
    'http://localhost:33418/callback',
    'http://127.0.0.1:6274/oauth/callback',
    'http://[::1]:8080/cb',
    'cursor://anysphere.cursor-mcp/oauth/callback',
    'vscode://vscode.github-authentication/did-authenticate',
    'com.example.mcpapp:/oauth2redirect',
  ]) assert.equal((await reg([uri])).status, 201, uri);
  for (const uri of [
    'javascript:alert(1)//',
    'data:text/html,hi',
    'file:///etc/passwd',
    'http://evil.example/cb',
    'http://192.168.1.5/cb',
    'https://user:pw@evil.example/cb',
    'https://ok.example/cb#frag',
    'https://intranet/cb',
    'myapp://cb',
    'chrome-extension://abc/cb',
    'not a url',
  ]) assert.equal((await reg([uri])).status, 400, uri);
  // STRICT_REDIRECTS keeps only known clients, this device, known app schemes and the owner's own list.
  const strict = { ...base(), STRICT_REDIRECTS: 'true', ALLOWED_REDIRECT_URIS: 'https://mine.example/cb' };
  assert.equal((await reg(['https://app.example.com/oauth/callback'], strict)).status, 400);
  assert.equal((await reg(['com.example.mcpapp:/oauth2redirect'], strict)).status, 400);
  for (const uri of ['https://mine.example/cb', 'https://claude.ai/api/mcp/auth_callback', 'cursor://anysphere.cursor-mcp/oauth/callback', 'http://localhost:1/cb']) {
    assert.equal((await reg([uri], strict)).status, 201, uri);
  }
  assert.equal((await reg(['http://localhost:1/cb'], { ...base(), ALLOW_LOCALHOST: 'false' })).status, 400);
});

test('a desktop app gets its code on its own URL scheme, and the page says where it goes', async () => {
  const env = base();
  const cb = 'cursor://anysphere.cursor-mcp/oauth/callback';
  const reg = await (await call(env, '/register', { method: 'POST', body: JSON.stringify({ redirect_uris: [cb], client_name: 'Cursor' }) })).json();
  const verifier = 'w'.repeat(60);
  const q = { response_type: 'code', client_id: reg.client_id, redirect_uri: cb, code_challenge: b64url(await sha256(verifier)), code_challenge_method: 'S256', state: 'st', resource: `${ORIGIN}/mcp` };
  const page = await (await call(env, `/authorize?${new URLSearchParams(q)}`)).text();
  assert.match(page, /the app that opens cursor:\/\/anysphere\.cursor-mcp/);
  const res = await call(env, '/authorize', form({ ...q, decision: 'allow', username: env.ICLOUD_USERNAME, password: env.ICLOUD_APP_PASSWORD }));
  const loc = new URL(res.headers.get('location'));
  assert.equal(loc.protocol, 'cursor:');
  assert.equal(loc.searchParams.get('state'), 'st');
  // This client sends its id with HTTP Basic auth instead of in the form.
  const tok = await call(env, '/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${btoa(`${encodeURIComponent(reg.client_id)}:`)}` },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: loc.searchParams.get('code'), redirect_uri: cb, code_verifier: verifier }).toString(),
  });
  assert.equal(tok.status, 200);
  assert.ok((await tok.json()).access_token);
});

test('not set up: short or missing app password', async () => {
  const env = { ...base(), ICLOUD_APP_PASSWORD: 'short' };
  assert.equal((await call(env, '/mcp', { method: 'POST', body: '{}' })).status, 503);
  assert.equal((await call(env, '/authorize?client_id=x')).status, 503);
  const home = await (await call(env, '/')).text();
  assert.match(home, /aria-label="missing"/);
});

test('deny goes back to the app with access_denied', async () => {
  const env = base();
  const reg = await (await call(env, '/register', { method: 'POST', body: JSON.stringify({ redirect_uris: [CB] }) })).json();
  const q = { response_type: 'code', client_id: reg.client_id, redirect_uri: CB, code_challenge: b64url(await sha256('v'.repeat(50))), code_challenge_method: 'S256', state: 's' };
  const res = await call(env, '/authorize', form({ ...q, decision: 'deny' }));
  assert.equal(new URL(res.headers.get('location')).searchParams.get('error'), 'access_denied');
});

test('tokens cannot be checked against password guesses without the random KV secret', async () => {
  const a = base();
  const b = { ...base() };
  const reg = (env) => call(env, '/register', { method: 'POST', body: JSON.stringify({ redirect_uris: [CB] }) }).then((r) => r.json());
  const [ca, cb] = [await reg(a), await reg(b)];
  // Same password, different random secret: the signatures differ, so the password alone verifies nothing.
  assert.notEqual(ca.client_id.split('.')[1], cb.client_id.split('.')[1]);
  assert.ok(a.STATE.m.get('signing-secret:v1').length >= 40);
  // A client registered on one server is unknown to the other.
  const q = { response_type: 'code', client_id: ca.client_id, redirect_uri: CB, code_challenge: b64url(await sha256('v'.repeat(50))), code_challenge_method: 'S256' };
  assert.equal((await call(b, '/authorize?' + new URLSearchParams(q))).status, 400);
  // Losing the KV secret signs everyone out.
  const t = await tokens(a);
  a.STATE.m.delete('signing-secret:v1');
  assert.equal((await rpc(a, t.access_token, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 401);
});

test('needs KV or a long TOKEN_SECRET', async () => {
  const env = { ...base(), STATE: undefined };
  assert.equal((await call(env, '/mcp', { method: 'POST', body: '{}' })).status, 503);
  const short = { ...env, TOKEN_SECRET: 'too-short' };
  assert.equal((await call(short, '/mcp', { method: 'POST', body: '{}' })).status, 503);
  const ok = { ...env, TOKEN_SECRET: 'x'.repeat(40) };
  const reg = await call(ok, '/register', { method: 'POST', body: JSON.stringify({ redirect_uris: [CB] }) });
  assert.equal(reg.status, 201);
});

test('networks: IPv6 /64 counts as one, and other networks are never locked out', async () => {
  const { networkOf } = await import('../src/oauth.js');
  assert.equal(networkOf('203.0.113.7'), '203.0.113.7');
  assert.equal(networkOf('2001:db8:1:2:aaaa::1'), '2001:db8:1:2::/64');
  assert.equal(networkOf('2001:db8:1:2:ffff:ffff:ffff:ffff'), '2001:db8:1:2::/64');
  assert.equal(networkOf('2001:db8::1'), '2001:db8:0:0::/64');

  const env = base();
  const at = (ip) => ({ ...form({}), headers: { 'content-type': 'application/x-www-form-urlencoded', 'cf-connecting-ip': ip } });
  const reg = await (await call(env, '/register', { method: 'POST', body: JSON.stringify({ redirect_uris: [CB] }) })).json();
  const q = { response_type: 'code', client_id: reg.client_id, redirect_uri: CB, code_challenge: b64url(await sha256('v'.repeat(50))), code_challenge_method: 'S256', state: 's' };
  const tryFrom = (ip, password) => call(env, '/authorize', { ...at(ip), body: new URLSearchParams({ ...q, username: env.ICLOUD_USERNAME, password, decision: 'allow' }).toString() });
  // An attacker hopping across one IPv6 /64 is still one network.
  for (let i = 0; i < 10; i++) assert.equal((await tryFrom(`2001:db8:1:2::${i + 1}`, 'nope')).status, 401);
  assert.equal((await tryFrom('2001:db8:1:2::99', env.ICLOUD_APP_PASSWORD)).status, 429);
  // Many other networks failing does not stop the owner on theirs.
  for (let n = 0; n < 60; n++) await tryFrom(`198.51.100.${n}`, 'nope');
  assert.equal((await tryFrom('203.0.113.7', env.ICLOUD_APP_PASSWORD)).status, 302);
});

test('the app password works with or without dashes, and the address with or without @icloud.com', async () => {
  const env = { ...base(), ICLOUD_USERNAME: 'Example.User@iCloud.com' };
  assert.equal((await signIn(env, { username: 'example.user', password: 'ABCDEFGHIJKLMNOP' })).res.status, 302);
  assert.equal((await signIn(env, { username: ' example.user@icloud.com ', password: 'abcd efgh ijkl mnop' })).res.status, 302);
  assert.equal((await signIn(env, { username: 'example.user@gmail.com', password: 'abcd-efgh-ijkl-mnop' })).res.status, 401);
});

test('READ_ONLY hides and refuses every tool that changes the account', async () => {
  const env = { ...base(), READ_ONLY: 'true' };
  const t = await tokens(env);
  const list = await (await rpc(env, t.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json();
  assert.ok(list.result.tools.length >= 8);
  assert.ok(list.result.tools.every((x) => x.annotations.readOnlyHint));
  const r = await (await rpc(env, t.access_token, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'send_message', arguments: { to: ['a@example.com'], body: 'x' } } })).json();
  assert.equal(r.error.code, -32602);
});

test('a tool can return a picture beside its JSON', async () => {
  const env = base();
  const t = await tokens(env);
  const r = await (await rpc(env, t.access_token, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_attachment', arguments: { uid: 103, index: 2 } } })).json();
  assert.equal(r.result.content[0].type, 'text');
  assert.equal(r.result.content[1].type, 'image');
  assert.equal(r.result.structuredContent.filename, 'map.png');
  assert.equal(r.result.structuredContent.__content, undefined);
});

test('the sign-in page loads nothing from elsewhere and labels its fields', async () => {
  const env = base();
  const reg = await (await call(env, '/register', { method: 'POST', body: JSON.stringify({ redirect_uris: [CB], client_name: 'Claude' }) })).json();
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: CB, code_challenge: b64url(await sha256('v'.repeat(50))), code_challenge_method: 'S256' });
  const res = await call(env, `/authorize?${q}`);
  const html = await res.text();
  assert.match(res.headers.get('content-security-policy'), /default-src 'none'/);
  assert.doesNotMatch(html, /<script|<link|src="http|url\(http|@import/i);
  assert.match(html, /<span>iCloud address<\/span>/);
  assert.match(html, /<span>App-specific password<\/span>/);
  assert.match(html, /account\.apple\.com/);
  assert.match(html, /github\.com\/JayPengX\/iCloud-MCP/);
  assert.ok(html.indexOf('value="allow"') < html.indexOf('value="deny"'), 'Enter means Allow');
});

test('discovery works the ways different MCP clients look for it, with CORS for browser clients', async () => {
  const env = base();
  for (const path of ['/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server/mcp', '/.well-known/openid-configuration']) {
    const r = await call(env, path);
    assert.equal(r.status, 200, path);
    assert.equal((await r.json()).registration_endpoint, `${ORIGIN}/register`);
  }
  const pr = await call(env, '/.well-known/oauth-protected-resource/mcp');
  assert.equal((await pr.json()).resource, `${ORIGIN}/mcp`);
  const pre = await call(env, '/mcp', { method: 'OPTIONS' });
  assert.match(pre.headers.get('access-control-allow-headers'), /mcp-session-id/);
  const unauth = await call(env, '/mcp', { method: 'POST', body: '{}' });
  assert.equal(unauth.status, 401);
  assert.match(unauth.headers.get('www-authenticate'), /resource_metadata=/);
  assert.match(unauth.headers.get('access-control-expose-headers'), /www-authenticate/);
});

test('an optional fixed API_TOKEN works for tools that cannot do OAuth, and only when long enough', async () => {
  const token = 'x'.repeat(40);
  const env = { ...base(), API_TOKEN: token };
  const ok = await (await rpc(env, token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json();
  assert.ok(ok.result.tools.length > 20);
  assert.equal((await rpc(env, 'y'.repeat(40), { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 401);
  assert.equal((await rpc({ ...base(), API_TOKEN: 'short' }, 'short', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 401);
});

test('resource indicators: tokens only for this server', async () => {
  const env = base();
  const reg = await (await call(env, '/register', { method: 'POST', body: JSON.stringify({ redirect_uris: [CB] }) })).json();
  const q = { response_type: 'code', client_id: reg.client_id, redirect_uri: CB, code_challenge: b64url(await sha256('v'.repeat(50))), code_challenge_method: 'S256', resource: 'https://other.example/mcp' };
  const res = await call(env, `/authorize?${new URLSearchParams(q)}`);
  assert.equal(new URL(res.headers.get('location')).searchParams.get('error'), 'invalid_target');
});

test('a refresh token works once (with a short grace for retries)', async () => {
  const env = base();
  const t = await tokens(env);
  const refresh = () => call(env, '/token', form({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: t.client_id }));
  assert.equal((await refresh()).status, 200);
  assert.equal((await refresh()).status, 200, 'a retry within the grace period still works');
  const key = [...env.STATE.m.keys()].find((k) => k.startsWith('rt-used:'));
  env.STATE.m.set(key, String(Math.floor(Date.now() / 1000) - 600));
  assert.equal((await refresh()).status, 400);
});

test('Claude-style client metadata URL signs in even when the document cannot be fetched', async () => {
  const env = base();
  const id = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
  const failing = { connect: fakeConnect(), metadataFetch: async () => new Response('blocked', { status: 403 }) };
  const q = { response_type: 'code', client_id: id, redirect_uri: CB, code_challenge: b64url(await sha256('v'.repeat(50))), code_challenge_method: 'S256', state: 's', resource: `${ORIGIN}/mcp` };
  const page = await handle(new Request(`${ORIGIN}/authorize?${new URLSearchParams(q)}`), env, failing);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /App-specific password/);
  const res = await handle(new Request(`${ORIGIN}/authorize`, form({ ...q, decision: 'allow', username: env.ICLOUD_USERNAME, password: env.ICLOUD_APP_PASSWORD })), env, failing);
  const code = new URL(res.headers.get('location')).searchParams.get('code');
  const tok = await handle(new Request(`${ORIGIN}/token`, form({ grant_type: 'authorization_code', code, client_id: id, redirect_uri: CB, code_verifier: 'v'.repeat(50) })), env, failing);
  assert.equal(tok.status, 200);
  // A readable document still limits the return addresses to the ones it lists.
  const env2 = base();
  const listing = { connect: fakeConnect(), metadataFetch: async () => new Response(JSON.stringify({ client_id: id, client_name: 'Claude', redirect_uris: [CB] })) };
  const bad = await handle(new Request(`${ORIGIN}/authorize?${new URLSearchParams({ ...q, redirect_uri: 'https://evil.example/cb' })}`), env2, listing);
  assert.equal(bad.status, 400);
  const good = await handle(new Request(`${ORIGIN}/authorize?${new URLSearchParams(q)}`), env2, listing);
  assert.equal(good.status, 200);
});
