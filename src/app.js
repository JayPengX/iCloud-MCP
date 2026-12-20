import { authorize, checkBearer, CORS, metadata, MIN_PASSWORD, ownerPassword, ownerReady, register, resourceMetadata, token } from './oauth.js';
import { handleMcp, VERSION } from './mcp.js';
import { homePage } from './pages.js';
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
  if (path.startsWith('/.well-known/oauth-protected-resource')) return json(resourceMetadata(origin), 200, CORS);
  if (path === '/register' && request.method === 'POST') return register(request, env);
  if (path === '/authorize' && (request.method === 'GET' || request.method === 'POST')) return authorize(request, env);
  if (path === '/token' && request.method === 'POST') return token(request, env);

  if (path === '/mcp') {
    if (!ownerReady(env)) {
      return json({ error: 'Not set up: the owner needs the ICLOUD_USERNAME and ICLOUD_APP_PASSWORD secrets and the STATE KV namespace.' }, 503, CORS);
    }
    const grant = await checkBearer(request, env);
    if (!grant) {
      return json({ error: 'invalid_token', error_description: 'Sign in first' }, 401, {
        ...CORS,
        'access-control-expose-headers': 'www-authenticate',
        'www-authenticate': `Bearer realm="mcp", resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
      });
    }
    return handleMcp(request, env, deps);
  }

  if (path === '/' && request.method === 'GET') {
    return homePage({
      origin,
      version: VERSION,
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
