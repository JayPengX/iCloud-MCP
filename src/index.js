import { connect } from 'cloudflare:sockets';
import { handle } from './app.js';
export { SseSession } from './sse.js';

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env, { connect, fetch: (...a) => fetch(...a) });
    } catch (e) {
      // Never echo request bodies or secrets; the message is ours or the mail server's.
      console.error('icloud-mcp error:', e?.message || e);
      return new Response('Something went wrong on this server.', { status: 500 });
    }
  },
};
