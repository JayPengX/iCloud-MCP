import { escapeHtml as e } from './util.js';

// Every page is self-contained: system fonts, inline CSS and inline SVG only, so a visit
// loads nothing from anywhere else and no third party learns about it.

const PROJECT = 'https://github.com/JayPengX/iCloud-MCP';
const APP_PASSWORDS = 'https://account.apple.com/';

const STYLE = `
:root{color-scheme:light dark;--bg:#f2f2f7;--card:#fff;--field:#fff;--text:#1d1d1f;--muted:#6e6e73;--faint:#8e8e93;--line:rgba(60,60,67,.18);--accent:#0071e3;--accent-press:#0062c4;--bad:#d70015;--bad-bg:rgba(215,0,21,.08);--good:#248a3d;--shadow:0 12px 40px rgba(0,0,0,.08),0 1px 2px rgba(0,0,0,.04)}
@media (prefers-color-scheme:dark){:root{--bg:#000;--card:#1c1c1e;--field:#2c2c2e;--text:#f5f5f7;--muted:#aeaeb2;--faint:#8e8e93;--line:rgba(84,84,88,.6);--accent:#0a84ff;--accent-press:#3d9bff;--bad:#ff453a;--bad-bg:rgba(255,69,58,.14);--good:#30d158;--shadow:none}}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html{-webkit-text-size-adjust:100%}
body{margin:0;min-height:100vh;min-height:100dvh;display:flex;flex-direction:column;align-items:center;justify-content:center;background:var(--bg);color:var(--text);font:17px/1.47 -apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang TC","Helvetica Neue",Helvetica,Arial,sans-serif;padding:max(28px,env(safe-area-inset-top)) max(20px,env(safe-area-inset-right)) max(24px,env(safe-area-inset-bottom)) max(20px,env(safe-area-inset-left))}
main{width:100%;max-width:400px;background:var(--card);border-radius:22px;padding:32px 24px 24px;box-shadow:var(--shadow)}
@media (max-width:480px){body{justify-content:flex-start;padding-top:max(44px,env(safe-area-inset-top))}main{background:transparent;box-shadow:none;padding:8px 4px 0}}
.mark{display:block;width:64px;height:64px;margin:0 auto 18px}
h1{font-size:26px;line-height:1.2;font-weight:700;letter-spacing:-.02em;text-align:center;margin:0 0 8px}
.lead{text-align:center;color:var(--muted);margin:0 0 24px;font-size:16px}
.lead b{color:var(--text);font-weight:600}
.group{background:var(--field);border:1px solid var(--line);border-radius:14px;overflow:hidden}
@media (max-width:480px){.group{background:var(--card)}}
.field{display:block;padding:10px 16px 11px;position:relative}
.field+.field{border-top:1px solid var(--line)}
.field span{display:block;font-size:13px;font-weight:600;color:var(--muted);margin-bottom:2px}
.field input{display:block;width:100%;border:0;outline:0;padding:0;margin:0;background:transparent;color:var(--text);font:inherit;font-size:17px;line-height:1.4}
.field input::placeholder{color:var(--faint)}
.field:focus-within span{color:var(--accent)}
.group:focus-within{border-color:var(--accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 22%,transparent)}
.help{font-size:13px;color:var(--muted);margin:10px 4px 0}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
.err{display:flex;gap:10px;align-items:flex-start;background:var(--bad-bg);color:var(--bad);border-radius:12px;padding:11px 14px;margin:0 0 16px;font-size:15px;font-weight:500}
.err svg{flex:none;margin-top:2px}
button{-webkit-appearance:none;appearance:none;display:block;width:100%;font:inherit;font-weight:600;font-size:17px;border:0;border-radius:14px;padding:14px;cursor:pointer}
.go{background:var(--accent);color:#fff;margin-top:22px}.go:active{background:var(--accent-press)}
.no{background:transparent;color:var(--accent);margin-top:6px;font-weight:500}
.go:focus-visible,.no:focus-visible{outline:3px solid color-mix(in srgb,var(--accent) 45%,transparent);outline-offset:2px}
.dest{display:flex;gap:10px;align-items:flex-start;background:color-mix(in srgb,var(--accent) 9%,transparent);border-radius:12px;padding:11px 14px;margin:-8px 0 20px;font-size:15px;color:var(--text)}
.dest svg{flex:none;margin-top:3px;color:var(--accent)}.dest b{font-weight:600;word-break:break-all}
.note{display:flex;gap:10px;font-size:13px;color:var(--muted);margin:20px 4px 0;line-height:1.45}
.note svg{flex:none;margin-top:1px;color:var(--faint)}
code{font:14px ui-monospace,"SF Mono",SFMono-Regular,Menlo,monospace;word-break:break-all}
.url{display:block;background:var(--field);border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin:6px 0 22px;user-select:all;-webkit-user-select:all}
.label{font-size:13px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;margin:0 4px}
.checks{list-style:none;padding:0;margin:6px 0 0;background:var(--field);border:1px solid var(--line);border-radius:12px;overflow:hidden}
.checks li{display:flex;align-items:center;gap:10px;padding:11px 14px;font-size:15px}
.checks li+li{border-top:1px solid var(--line)}
.dot{width:20px;height:20px;border-radius:50%;display:grid;place-items:center;flex:none;color:#fff;font-size:12px;font-weight:700}
.dot.ok{background:var(--good)}.dot.miss{background:var(--bad)}
footer{margin-top:28px;font-size:13px;color:var(--faint);text-align:center}
footer a{color:var(--muted)}
footer svg{vertical-align:-3px;margin-right:5px}
`;

const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; base-uri 'none'",
};

// A cloud with a key, drawn inline so nothing is fetched.
const MARK = `<svg class="mark" viewBox="0 0 64 64" aria-hidden="true"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5ac8fa"/><stop offset="1" stop-color="#007aff"/></linearGradient></defs><rect width="64" height="64" rx="15" fill="url(#g)"/><path d="M21 43h22a8 8 0 0 0 .9-15.95A11 11 0 0 0 22.6 25.2 9 9 0 0 0 21 43z" fill="#fff"/><circle cx="29.5" cy="34" r="3.2" fill="#007aff"/><path d="M32 34h8.5v3.2M37.2 34v2.4" stroke="#007aff" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const GITHUB = `<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="currentColor"><path d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.33c-2.23.48-2.7-1.07-2.7-1.07-.36-.92-.89-1.17-.89-1.17-.73-.5.05-.49.05-.49.8.06 1.23.83 1.23.83.72 1.22 1.88.87 2.33.66.07-.52.28-.87.5-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.22 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.28.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48v2.2c0 .21.15.46.55.38A8 8 0 0 0 8 0z"/></svg>`;

const INFO = `<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="currentColor"><path d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1zm0 3.1a.95.95 0 1 1 0 1.9.95.95 0 0 1 0-1.9zM9.2 12H6.8v-1h.7V8H6.9V7h2v4h.3v1z"/></svg>`;

const ALERT = `<svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true" fill="currentColor"><path d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1zm.9 10.6H7.1V9.9h1.8v1.7zm0-3H7.1L6.9 4.4h2.2l-.2 4.2z"/></svg>`;

const FOOTER = `<footer><a href="${PROJECT}" rel="noopener noreferrer">${GITHUB}iCloud MCP is open source</a></footer>`;

function page(title, body, status = 200) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex,nofollow"><meta name="color-scheme" content="light dark"><meta name="theme-color" content="#f2f2f7" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#000000" media="(prefers-color-scheme: dark)"><meta name="format-detection" content="telephone=no"><title>${e(title)}</title><style>${STYLE}</style></head><body><main>${body}</main>${FOOTER}</body></html>`;
  return new Response(html, { status, headers: HEADERS });
}

export function messagePage(title, text, status = 200) {
  return page(title, `${MARK}<h1>${e(title)}</h1><p class="lead">${e(text)}</p>`, status);
}

export function approvePage({ req, clientName, clientSource, returnTo, host, error, status = 200 }) {
  const hidden = Object.entries(req)
    .map(([k, v]) => `<input type="hidden" name="${e(k)}" value="${e(v)}">`)
    .join('');
  return page(
    'Sign in to connect iCloud',
    `${MARK}<h1>Connect your iCloud</h1>
<p class="lead"><b>${e(clientName)}</b>${clientSource ? ` (described by ${e(clientSource)})` : ''} is asking to use your Mail, Calendars, Reminders and Contacts through <b>${e(host)}</b>.</p>
<div class="dest">${INFO}<span>After you allow it, you go back to <b>${e(returnTo.label)}</b>.</span></div>
${error ? `<div class="err" role="alert">${ALERT}<span>${e(error)}</span></div>` : ''}
<form method="post" action="/authorize">${hidden}
<div class="group">
<label class="field"><span>iCloud address</span><input type="email" name="username" inputmode="email" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="name@icloud.com" required autofocus enterkeyhint="next"></label>
<label class="field"><span>App-specific password</span><input type="password" name="password" autocomplete="current-password" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="xxxx-xxxx-xxxx-xxxx" required enterkeyhint="go"></label>
</div>
<p class="help">Not your Apple Account password. Make an app-specific password at <a href="${APP_PASSWORDS}" target="_blank" rel="noopener noreferrer">account.apple.com</a> under Sign-In and Security.</p>
<button class="go" type="submit" name="decision" value="allow">Allow</button>
<button class="no" type="submit" name="decision" value="deny" formnovalidate>Don't Allow</button>
</form>
<p class="note">${INFO}<span>Any MCP app can ask, and it picks its own name. Allow it only if you started this connection yourself and you know ${returnTo.kind === 'web' ? 'that website' : 'that app'}. Only the owner's own iCloud details are accepted here.</span></p>`,
    status,
  );
}

export function homePage({ origin, checks }) {
  const items = checks
    .map(([label, ok]) => `<li><span class="dot ${ok ? 'ok' : 'miss'}" aria-label="${ok ? 'done' : 'missing'}">${ok ? '✓' : '!'}</span>${e(label)}</li>`)
    .join('');
  const ready = checks.every(([, ok]) => ok);
  return page(
    'iCloud MCP',
    `${MARK}<h1>iCloud MCP</h1>
<p class="lead">A private MCP server that lets its owner's AI assistant, in any app that supports MCP, use their iCloud Mail, Calendars, Reminders and Contacts.</p>
<p class="label">Connector URL</p>
<code class="url">${e(origin)}/mcp</code>
<p class="label">${ready ? 'Ready' : 'Setup'}</p>
<ul class="checks">${items}</ul>
<p class="help">Works with any app that supports remote MCP servers. Setup steps are in the <a href="${PROJECT}#readme" rel="noopener noreferrer">README</a>.</p>`,
  );
}
