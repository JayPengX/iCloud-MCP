import { authorize, checkBearer, CORS, metadata, MIN_PASSWORD, ownerPassword, ownerReady, register, resourceMetadata, token } from './oauth.js';
import { handleMcp } from './mcp.js';
import { homePage } from './pages.js';
import { openSse, postSse } from './sse.js';
import { json } from './util.js';

export async function handle(request, env, deps) {
  const url = new URL(request.url);
  const origin = env.PUBLIC_ORIGIN || url.origin;
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  // Some clients add the resource path after the well-known name (RFC 8414 section 3.1).
  if (/^\/\.well-known\/(oauth-authorization-server|openid-configuration)(\/mcp)?$/.test(path)) {
    return json(metadata(origin), 200, CORS);
  }
  // RFC 9728: the document for an endpoint lives at the well-known name plus that endpoint's path.
  const prm = /^\/\.well-known\/oauth-protected-resource(\/mcp|\/sse|\/messages)?$/.exec(path);
  if (prm) return json(resourceMetadata(origin, prm[1] === '/messages' ? '/sse' : prm[1] || '/mcp'), 200, CORS);
  if (path === '/register' && request.method === 'POST') return register(request, env);
  if (path === '/authorize' && (request.method === 'GET' || request.method === 'POST')) return authorize(request, env, deps);
  if (path === '/token' && request.method === 'POST') return token(request, env, deps);

  const isSse = path === '/sse' && request.method === 'GET';
  const isSsePost = (path === '/messages' || path === '/sse/messages' || path === '/message') && request.method === 'POST';
  if (path === '/mcp' || isSse || isSsePost) {
    if (!ownerReady(env)) {
      return json({ error: 'Not set up: the owner needs the ICLOUD_USERNAME and ICLOUD_APP_PASSWORD secrets and the STATE KV namespace.' }, 503, CORS);
    }
    const grant = await checkBearer(request, env);
    if (!grant) {
      return json({ error: 'invalid_token', error_description: 'Sign in first' }, 401, {
        ...CORS,
        'www-authenticate': `Bearer realm="mcp", resource_metadata="${origin}/.well-known/oauth-protected-resource${path === '/mcp' ? '/mcp' : '/sse'}", scope="icloud"`,
      });
    }
    if (isSse) return openSse(request, env, deps, grant, origin);
    if (isSsePost) return postSse(request, env, deps, grant);
    return handleMcp(request, env, deps);
  }

  if (path === '/' && request.method === 'GET') {
    return homePage({
      origin,
      checks: [
        ['ICLOUD_USERNAME secret', !!env.ICLOUD_USERNAME],
        [`ICLOUD_APP_PASSWORD secret (${MIN_PASSWORD}+ characters)`, ownerPassword(env).length >= MIN_PASSWORD],
        ['STATE KV namespace (signing secret, wrong-try limits)', !!env.STATE],
      ],
    });
  }
  if (path === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n', { headers: { 'content-type': 'text/plain' } });
  return new Response('Not found', { status: 404 });
}
