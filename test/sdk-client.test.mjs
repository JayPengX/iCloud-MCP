// End-to-end check with the official MCP TypeScript SDK client: OAuth discovery, dynamic
// registration, a client ID metadata document, a typed-in client id, PKCE, token refresh,
// and both transports (Streamable HTTP and the older HTTP+SSE).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { handle } from '../src/app.js';
import { SseSession } from '../src/sse.js';
import { fakeConnect } from './fake-imap.js';

class KV {
  constructor() { this.m = new Map(); }
  async get(k) { return this.m.has(k) ? this.m.get(k) : null; }
  async put(k, v) { this.m.set(k, v); }
}

// Stands in for the SSE Durable Object namespace, using the real SseSession class.
class FakeNamespace {
  constructor() { this.objects = new Map(); }
  newUniqueId() {
    const hex = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');
    return { toString: () => hex };
  }
  idFromString(s) {
    if (!/^[0-9a-f]{64}$/.test(s)) throw new Error('bad id');
    return { toString: () => s };
  }
  get(id) {
    const key = id.toString();
    if (!this.objects.has(key)) this.objects.set(key, new SseSession({}, {}));
    const obj = this.objects.get(key);
    return { fetch: (url, init) => obj.fetch(new Request(url, init)) };
  }
}

const CIMD_URL = 'https://app.example.com/oauth/client.json';

async function startServer() {
  const env = { ICLOUD_USERNAME: 'owner@example.com', ICLOUD_APP_PASSWORD: 'abcd-efgh-ijkl-mnop', STATE: new KV() };
  const metadataFetch = async (url) =>
    url === CIMD_URL
      ? new Response(JSON.stringify({ client_id: CIMD_URL, client_name: 'Metadata App', redirect_uris: ['http://localhost:9/callback'], token_endpoint_auth_method: 'none' }))
      : new Response('no', { status: 404 });
  const deps = { connect: fakeConnect(), sse: new FakeNamespace(), metadataFetch };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const url = `http://127.0.0.1:${server.address().port}${req.url}`;
    const request = new Request(url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) });
    const response = await handle(request, env, deps);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) Readable.fromWeb(response.body).pipe(res);
    else res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const stop = () => {
    for (const o of deps.sse.objects.values()) o.close();
    server.closeAllConnections();
    server.close();
  };
  return { env, server: { close: stop }, url: `http://127.0.0.1:${server.address().port}` };
}

// An OAuth provider that "is" the owner: it fills in the sign-in page itself.
function ownerProvider(env, { clientInformation, clientMetadataUrl } = {}) {
  let info = clientInformation;
  let tokens;
  let verifier;
  let code;
  return {
    clientMetadataUrl,
    get redirectUrl() { return 'http://localhost:9/callback'; },
    get clientMetadata() { return { client_name: 'SDK test', redirect_uris: ['http://localhost:9/callback'], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }; },
    clientInformation: () => info,
    saveClientInformation: (i) => { info = i; },
    tokens: () => tokens,
    saveTokens: (t) => { tokens = t; },
    saveCodeVerifier: (v) => { verifier = v; },
    codeVerifier: () => verifier,
    async redirectToAuthorization(authUrl) {
      const page = await fetch(authUrl);
      assert.equal(page.status, 200, await page.clone().text());
      assert.match(await page.text(), /App-specific password/);
      const form = new URLSearchParams(authUrl.searchParams);
      form.set('username', env.ICLOUD_USERNAME);
      form.set('password', env.ICLOUD_APP_PASSWORD);
      form.set('decision', 'allow');
      const res = await fetch(new URL('/authorize', authUrl), { method: 'POST', body: form, redirect: 'manual' });
      const loc = new URL(res.headers.get('location'));
      code = loc.searchParams.get('code');
      assert.ok(code, `no code: ${loc}`);
    },
    get code() { return code; },
    get info() { return info; },
    setTokens: (t) => { tokens = t; },
  };
}

async function connectWith(makeTransport, provider) {
  const transport = makeTransport();
  const client = new Client({ name: 'sdk-test', version: '1' });
  try {
    await client.connect(transport);
    return client;
  } catch (e) {
    if (!(e instanceof UnauthorizedError)) throw e;
    await transport.finishAuth(provider.code);
  }
  const fresh = new Client({ name: 'sdk-test', version: '1' });
  await fresh.connect(makeTransport());
  return fresh;
}

test('official SDK: Streamable HTTP with dynamic registration, tools, and token refresh', async () => {
  const { env, server, url } = await startServer();
  try {
    const provider = ownerProvider(env);
    const client = await connectWith(() => new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { authProvider: provider }), provider);
    const { tools } = await client.listTools();
    assert.ok(tools.some((t) => t.name === 'search_messages') && tools.some((t) => t.name === 'create_event'));
    const r = await client.callTool({ name: 'list_mailboxes', arguments: { include_counts: false } });
    assert.ok(r.structuredContent.mailboxes.length >= 2);
    const pic = await client.callTool({ name: 'get_attachment', arguments: { uid: 103, index: 2 } });
    assert.equal(pic.content[1].type, 'image');
    await client.close();

    // Refresh: the old access token is dropped; the SDK must refresh with the refresh token, once.
    const old = provider.tokens();
    provider.setTokens({ ...old, access_token: 'expired.token' });
    const again = new Client({ name: 'sdk-test', version: '1' });
    await again.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { authProvider: provider }));
    assert.notEqual(provider.tokens().refresh_token, old.refresh_token, 'refresh tokens rotate');
    await again.listTools();
    await again.close();
  } finally {
    server.close();
  }
});

test('official SDK: older HTTP+SSE transport', async () => {
  const { env, server, url } = await startServer();
  try {
    const provider = ownerProvider(env);
    const client = await connectWith(() => new SSEClientTransport(new URL(`${url}/sse`), { authProvider: provider }), provider);
    const { tools } = await client.listTools();
    assert.ok(tools.length > 20);
    const r = await client.callTool({ name: 'search_messages', arguments: { limit: 2 } });
    assert.equal(r.structuredContent.returned, 2);
    await client.close();
  } finally {
    server.close();
  }
});

test('official SDK: a client ID metadata document instead of registration', async () => {
  const { env, server, url } = await startServer();
  try {
    const provider = ownerProvider(env, { clientMetadataUrl: CIMD_URL });
    const client = await connectWith(() => new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { authProvider: provider }), provider);
    assert.equal(provider.info.client_id, CIMD_URL);
    assert.ok((await client.listTools()).tools.length);
    await client.close();
  } finally {
    server.close();
  }
});

test('official SDK: a client id typed in by hand, with no registration', async () => {
  const { env, server, url } = await startServer();
  try {
    const provider = ownerProvider(env, { clientInformation: { client_id: 'my-desktop-app' } });
    const client = await connectWith(() => new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { authProvider: provider }), provider);
    assert.ok((await client.listTools()).tools.length);
    await client.close();
  } finally {
    server.close();
  }
});
