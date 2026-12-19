import { escapeHtml as e } from './util.js';

const STYLE = `
:root{color-scheme:light dark;--bg:#f5f5f7;--card:#fff;--text:#1d1d1f;--muted:#6e6e73;--line:#d2d2d7;--accent:#0071e3;--bad:#d70015}
@media (prefers-color-scheme:dark){:root{--bg:#000;--card:#1c1c1e;--text:#f5f5f7;--muted:#98989d;--line:#38383a;--accent:#2997ff;--bad:#ff453a}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--text);font:16px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang TC","Helvetica Neue",sans-serif;padding:24px}
main{width:100%;max-width:420px;background:var(--card);border-radius:20px;padding:28px;box-shadow:0 1px 3px rgba(0,0,0,.08)}
h1{font-size:22px;margin:0 0 6px}p{margin:8px 0;color:var(--muted)}.who{color:var(--text);font-weight:600}
label{display:block;margin:18px 0 6px;font-weight:600}input[type=password],input[type=email]{width:100%;font:inherit;padding:12px 14px;border-radius:12px;border:1px solid var(--line);background:transparent;color:inherit}
.row{display:flex;flex-direction:row-reverse;gap:10px;margin-top:18px}button{flex:1;font:inherit;font-weight:600;padding:12px;border-radius:12px;border:0;cursor:pointer}
.go{background:var(--accent);color:#fff}.no{background:transparent;color:var(--text);border:1px solid var(--line)}
.err{color:var(--bad);font-weight:600}code{font:14px ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-all}
ul{padding-left:20px;color:var(--muted)}li{margin:4px 0}.ok{color:#34c759}.miss{color:var(--bad)}
`;

const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
};

function page(title, body, status = 200) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${e(title)}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
  return new Response(html, { status, headers: HEADERS });
}

export function messagePage(title, text, status = 200) {
  return page(title, `<h1>${e(title)}</h1><p>${e(text)}</p>`, status);
}

export function approvePage({ req, clientName, returnHost, host, error, status = 200 }) {
  const hidden = Object.entries(req)
    .map(([k, v]) => `<input type="hidden" name="${e(k)}" value="${e(v)}">`)
    .join('');
  return page(
    'Allow access to your iCloud?',
    `<h1>Allow access to your iCloud?</h1>
<p><span class="who">${e(clientName)}</span> wants to use the mail, calendars, reminders and contacts on <span class="who">${e(host)}</span>.</p>
<p>After you allow it, you go back to <code>${e(returnHost)}</code>. The app chose its own name, so allow it only if you started this and you know that address.</p>
${error ? `<p class="err">${e(error)}</p>` : ''}
<form method="post" action="/authorize">${hidden}
<label for="u">iCloud Mail address</label>
<input id="u" type="email" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" autofocus>
<label for="p">App-specific password</label>
<input id="p" type="password" name="password" autocomplete="current-password">
<p>The same address and app-specific password that this server's owner saved in Cloudflare.</p>
<div class="row"><button class="go" name="decision" value="allow">Allow</button><button class="no" name="decision" value="deny">Deny</button></div>
</form>`,
    status,
  );
}

export function homePage({ origin, checks, version }) {
  const items = checks.map(([label, ok]) => `<li><span class="${ok ? 'ok' : 'miss'}">${ok ? '✓' : '✗'}</span> ${e(label)}</li>`).join('');
  return page(
    'iCloud MCP',
    `<h1>iCloud MCP</h1>
<p>A private MCP server that lets its owner's AI assistant use their iCloud Mail, Calendars, Reminders and Contacts.</p>
<p>Connector URL</p><p><code>${e(origin)}/mcp</code></p>
<p>Setup</p><ul>${items}</ul>
<p>Version ${e(version)}. Source and setup steps: <code>github.com/JayPengX/iCloud-MCP</code></p>`,
  );
}
