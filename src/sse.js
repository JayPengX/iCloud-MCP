// The older MCP transport (HTTP+SSE, protocol 2024-11-05), for apps that still use it.
// GET /sse opens an event stream and names a /messages address; replies to what the app
// POSTs there come back on that stream. A Worker can't hold a stream across requests by
// itself, so each stream lives in a small Durable Object (the SSE binding), which keeps
// nothing on disk and goes away when the app disconnects.
import { CORS } from './oauth.js';
import { runMessages } from './mcp.js';
import { json } from './util.js';

const enc = new TextEncoder();
const STREAM_HEADERS = { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no', ...CORS };

export class SseSession {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.writer = null;
    this.owner = null;
    this.timer = null;
  }

  close() {
    clearInterval(this.timer);
    this.timer = null;
    const w = this.writer;
    this.writer = null;
    if (w) w.close().catch(() => {});
  }

  async send(text) {
    if (!this.writer) return false;
    try {
      await this.writer.write(enc.encode(text));
      return true;
    } catch {
      this.close();
      return false;
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/open') {
      this.close();
      const { readable, writable } = new TransformStream();
      this.writer = writable.getWriter();
      this.owner = request.headers.get('x-owner');
      const endpoint = `${url.searchParams.get('base') || ''}/messages?sessionId=${encodeURIComponent(url.searchParams.get('sid'))}`;
      this.send(`event: endpoint\ndata: ${endpoint}\n\n`);
      // Comments keep proxies and the app from closing a quiet stream.
      this.timer = setInterval(() => this.send(': keep-alive\n\n'), 15000);
      return new Response(readable, { headers: STREAM_HEADERS });
    }
    if (url.pathname === '/check') {
      if (!this.writer) return new Response('gone', { status: 410 });
      return new Response(null, { status: request.headers.get('x-owner') === this.owner ? 204 : 403 });
    }
    if (url.pathname === '/push') {
      if (!this.writer) return new Response('gone', { status: 410 });
      if (request.headers.get('x-owner') !== this.owner) return new Response('not yours', { status: 403 });
      const ok = await this.send(`event: message\ndata: ${await request.text()}\n\n`);
      return new Response(null, { status: ok ? 202 : 410 });
    }
    return new Response('not found', { status: 404 });
  }
}

// Where the streams live: the SSE Durable Object binding, or one handed in (tests).
function sessions(env, deps) {
  return deps?.sse || env.SSE || null;
}

export async function openSse(request, env, deps, grant, origin) {
  const ns = sessions(env, deps);
  if (!ns) {
    return json({ error: 'This server has no SSE binding, so only the Streamable HTTP endpoint /mcp is available.' }, 501, CORS);
  }
  const id = ns.newUniqueId();
  const sid = id.toString();
  const u = new URL(request.url);
  const base = u.pathname.replace(/\/sse\/?$/, '');
  return ns.get(id).fetch(`https://sse/open?sid=${encodeURIComponent(sid)}&base=${encodeURIComponent(base)}`, { headers: { 'x-owner': grant.c } });
}

export async function postSse(request, env, deps, grant) {
  const ns = sessions(env, deps);
  const sid = new URL(request.url).searchParams.get('sessionId') || '';
  if (!ns || !/^[0-9a-f]{64}$/.test(sid)) return json({ error: 'Unknown or missing sessionId; open /sse first' }, 404, CORS);
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400, CORS);
  }
  let stub;
  try {
    stub = ns.get(ns.idFromString(sid));
  } catch {
    return json({ error: 'Unknown sessionId; open /sse again' }, 404, CORS);
  }
  // Check the stream is open and this sign-in's before running anything.
  const check = await stub.fetch('https://sse/check', { headers: { 'x-owner': grant.c } });
  if (check.status === 403) return json({ error: 'That session belongs to another sign-in' }, 403, CORS);
  if (check.status !== 204) return json({ error: 'That stream has closed; open /sse again' }, 404, CORS);
  const reply = await runMessages(body, env, deps);
  if (reply) {
    const r = await stub.fetch('https://sse/push', { method: 'POST', headers: { 'x-owner': grant.c }, body: JSON.stringify(reply) });
    if (r.status === 403) return json({ error: 'That session belongs to another sign-in' }, 403, CORS);
    if (r.status !== 202) return json({ error: 'That stream has closed; open /sse again' }, 404, CORS);
  }
  return new Response('Accepted', { status: 202, headers: CORS });
}
