<p align="center">
  <img src="docs/icon.svg" width="96" height="96" alt="">
</p>

<h1 align="center">iCloud MCP</h1>

<p align="center">
  <b>Your iCloud, in the AI app you already use.</b><br>
  <a href="#set-it-up-about-10-minutes"><b>Set it up in 10 minutes</b></a> · <a href="#繁體中文">繁體中文說明</a>
</p>

<p align="center">
  <img alt="MCP" src="https://img.shields.io/badge/MCP-remote_server-000000?logo=modelcontextprotocol&logoColor=fff"> <img alt="Cloudflare" src="https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=fff"> <img alt="JavaScript" src="https://img.shields.io/badge/JavaScript-no_dependencies-F7DF1E?logo=javascript&logoColor=000"> <a href="https://github.com/JayPengX/iCloud-MCP/actions/workflows/test.yml"><img alt="Test" src="https://github.com/JayPengX/iCloud-MCP/actions/workflows/test.yml/badge.svg"></a> <img alt="License" src="https://img.shields.io/badge/License-MIT-blue">
</p>

A small [MCP](https://modelcontextprotocol.io) server that lets your AI assistant use your **iCloud Mail, Calendars, Reminders and Contacts**. It works with any app that supports remote MCP servers: ChatGPT, Claude, Cursor, VS Code, Gemini CLI and others. You run it on your own free Cloudflare account, so your Apple password never goes to anyone else: it lives as a secret in your Cloudflare account and nowhere else.

<p align="center">
  <a href="https://deploy.workers.cloudflare.com/?url=https://github.com/JayPengX/iCloud-MCP"><img src="https://deploy.workers.cloudflare.com/button" alt="Deploy to Cloudflare"></a>
</p>

## Features

Everything below works with an Apple **app-specific password**, which is all this server needs.

| Area | Read | Change |
| --- | --- | --- |
| **Mail** (IMAP, SMTP) | `list_mailboxes` (with unread counts), `search_messages` (one folder or every folder), `read_message`, `get_attachment` (text, pictures, PDFs and other files up to 5 MB) | `send_message` (new mail, a threaded reply, or reply all; cc and bcc), `forward_message` (with its attachments), `save_draft`, `mark_messages` (read, unread, flagged), `move_messages` (archive, trash, any folder) |
| **Calendars** (CalDAV) | `list_calendars`, `list_events` (repeating events expanded; organizer and invitees shown) | `create_event` (once or repeating), `update_event`, `delete_event` (a whole series or just one occurrence) |
| **Reminders** (CalDAV) | `list_reminders` | `create_reminder`, `update_reminder` (including marking done), `delete_reminder` |
| **Contacts** (CardDAV) | `search_contacts` (optionally within a group), `get_contact`, `list_contact_groups` | `create_contact`, `update_contact`, `delete_contact`, `change_contact_group` (add to or remove from a group) |

Reading mail never marks it as read. Tools that send, change or delete are marked as such (MCP's `readOnlyHint` and `destructiveHint`), so apps that honor those marks ask you before using them. Set `READ_ONLY=true` to hide them completely.

### What Apple doesn't allow with an app-specific password

- **Reminders from the newer Reminders app** (lists upgraded in iOS 13 or later) aren't shared over CalDAV, so only older-style lists show up in `list_reminders`. On most accounts that means none; `list_reminders` then says so.
- **Notes**: only very old notes were ever reachable over IMAP; current iCloud Notes are not.
- **iCloud Drive, Photos, Find My, Messages, Keychain, Health**: Apple offers no app-password access to these.

## How it keeps your account private

- **Your password stays with you.** You paste your app-specific password into your own Cloudflare account as a secret. It is not in this code, not in any log, and the author of this project never sees it.
- **Only you can connect.** When an app connects, a sign-in page on your server asks for your iCloud Mail address and the same app-specific password you saved in Cloudflare. Without them, nobody gets a token, even if they know your server's address. There is no extra password to make up or remember.
- **Cutting access is one step.** Revoke the app-specific password at Apple and every connected app is cut off at once (the server can no longer reach your account, and its tokens stop working when you save a new one).
- **Nothing is stored.** Each request opens a fresh connection to iCloud, does what was asked and closes it. The only things kept (in Cloudflare KV) are a random signing secret, counters of wrong sign-in tries, used one-time sign-in codes, and where iCloud keeps your calendars and contacts.
- **Tokens can't be used to guess your password.** Every token is signed with your app password mixed with that random secret, so someone holding a token (or the public code) can't test guesses offline.
- **Wrong tries are limited** to 10 per hour per network (one IPv4 address, or one IPv6 /64 block). There is no shared limit, so someone guessing from elsewhere can't lock you out.
- **Any MCP app can ask, but only you can say yes.** Apps register themselves (OAuth dynamic client registration) and the sign-in page shows plainly where it will send you back to: a website, an app on your device, or a desktop app's own link like `cursor://`. Allow it only if you started the connection. Sign-ins never return to `javascript:`, `data:`, `file:` or plain-`http` addresses other than your own device. Set `STRICT_REDIRECTS=true` to accept only well-known apps (Claude, ChatGPT, VS Code, Cursor and the like), your own device, and addresses you list in `ALLOWED_REDIRECT_URIS`.

## Set it up (about 10 minutes)

You need an Apple Account with two-factor authentication (needed for app-specific passwords) and a free [Cloudflare](https://dash.cloudflare.com/sign-up) account.

### 1. Make an app-specific password

1. Go to [account.apple.com](https://account.apple.com) and sign in.
2. Open **Sign-In and Security** › **App-Specific Passwords**.
3. Create one and name it something like `Cloudflare MCP`.
4. Copy the password (it looks like `abcd-efgh-ijkl-mnop`). Keep it for step 3: you'll paste it into Cloudflare, and type it once more when you connect your AI app. Don't share it with anyone.

### 2. Deploy the Worker

**Option A, the button:** press **Deploy to Cloudflare** at the top of this page. Cloudflare copies this project into your GitHub account, creates the storage it needs and asks you for the two secrets from step 3 right there.

**Option B, the command line:**

```sh
git clone https://github.com/JayPengX/iCloud-MCP.git
cd iCloud-MCP
npm install
npx wrangler login
npx wrangler deploy
```

`wrangler deploy` prints your server's address, like `https://icloud-mcp.<your-subdomain>.workers.dev`.

To use your own domain instead, add this to `wrangler.toml` and deploy again:

```toml
routes = [{ pattern = "icloud.example.com", custom_domain = true }]
```

### 3. Add your two secrets

| Secret | What to put in it |
| --- | --- |
| `ICLOUD_USERNAME` | Your iCloud Mail address, like `you@icloud.com` |
| `ICLOUD_APP_PASSWORD` | The app-specific password from step 1 |

From the command line (each command asks you to paste the value, so it never shows on screen or in your shell history):

```sh
npx wrangler secret put ICLOUD_USERNAME
npx wrangler secret put ICLOUD_APP_PASSWORD
```

Or in the Cloudflare dashboard: **Workers & Pages** › your Worker › **Settings** › **Variables and Secrets** › **Add**, choose type **Secret** for each one, then **Deploy**.

Always choose type **Secret**, never a plain-text variable: a plain-text variable shows its value in the dashboard to anyone who opens it. A Worker can't tell the two apart while it runs, so this project checks before each deploy instead: `wrangler deploy` stops if either name appears under `[vars]` in `wrangler.toml`. A value typed into the dashboard as plain text can't be caught that way, so pick Secret there.

Optionally add a plain variable `DEFAULT_TIMEZONE` with your time zone (like `Asia/Taipei`) so calendar times are shown and entered in it.

Open your server's address in a browser. Every line of the setup checklist should show ✓.

### 4. Connect your AI app

Your connector address is your server's address with `/mcp` at the end, like `https://icloud-mcp.<your-subdomain>.workers.dev/mcp`. Any app that supports remote MCP servers can use it. Apps that still use MCP's older HTTP+SSE transport connect to `/sse` instead. When the app connects, your server's sign-in page opens: type your iCloud Mail address and the app-specific password, then press **Allow**.

Menu names change between versions, so look for "connectors", "MCP servers" or "tools" if a step below doesn't match.

- **ChatGPT**: in **Settings** › **Apps & Connectors**, turn on **Developer mode** under **Advanced**, then **Create** a connector with your `/mcp` address and OAuth sign-in.
- **Claude** (web, desktop, mobile): **Customize** › **Connectors** › **Add custom connector**, paste the address, then **Connect**.
- **Claude Code**: `claude mcp add --transport http icloud https://YOUR-SERVER/mcp`, then run `/mcp` in Claude Code to sign in.
- **VS Code** (Copilot agent mode): add to `.vscode/mcp.json`, or your user `mcp.json`, then press **Start** above the entry:
  ```json
  { "servers": { "icloud": { "type": "http", "url": "https://YOUR-SERVER/mcp" } } }
  ```
- **Cursor**: add to `~/.cursor/mcp.json` (or **Settings** › **MCP**):
  ```json
  { "mcpServers": { "icloud": { "url": "https://YOUR-SERVER/mcp" } } }
  ```
- **Gemini CLI**: add to `~/.gemini/settings.json`, then run `/mcp auth icloud`:
  ```json
  { "mcpServers": { "icloud": { "httpUrl": "https://YOUR-SERVER/mcp" } } }
  ```
- **Apps that only run local MCP servers**: use [`mcp-remote`](https://www.npmjs.com/package/mcp-remote) as a bridge, with the command `npx mcp-remote https://YOUR-SERVER/mcp`. It opens the sign-in page in your browser.

Try asking: *"What unread mail do I have from this week?"* or *"What's on my calendar tomorrow?"*

#### What works where

| Your app supports | Use |
| --- | --- |
| Remote MCP over Streamable HTTP with OAuth (most current apps) | `https://YOUR-SERVER/mcp` |
| Remote MCP over the older HTTP+SSE transport | `https://YOUR-SERVER/sse` |
| OAuth, but asks you for a client ID instead of registering itself | Type any short name as the client ID (for example `my-laptop`) and leave the client secret empty. Apps that identify themselves with a client ID metadata URL work too. |
| Only a fixed token in a header (some agent frameworks, automation tools, API playgrounds) | Set the optional `API_TOKEN` secret (32+ random characters) and send `Authorization: Bearer <API_TOKEN>`. Anyone with this token can use your iCloud through the server, so keep it as safe as the app password. |
| Only local (stdio) MCP servers | Run `npx mcp-remote https://YOUR-SERVER/mcp` as the server command. |

Checked against the official MCP TypeScript SDK client and the MCP Inspector, over both transports, with dynamic registration, a client ID metadata document, a typed-in client ID and token refresh (`npm test` runs the SDK checks).

What can't connect: an app that supports neither OAuth nor a custom `Authorization` header has no way to prove it's yours, so it can't use this server. Neither can an app that requires a client secret it can't leave empty: this server only has public clients, since a secret in an app on your device protects nothing.

## Settings

| Name | Type | Default | What it does |
| --- | --- | --- | --- |
| `ICLOUD_USERNAME` | secret | required | iCloud Mail address; also what you type to sign in |
| `ICLOUD_APP_PASSWORD` | secret | required | Apple app-specific password; also what you type to sign in, and changing it signs every app out |
| `TOKEN_SECRET` | secret | none | Optional: a random string of 32+ characters to sign tokens with instead of the secret kept in KV; change it to sign every app out |
| `DEFAULT_TIMEZONE` | variable | `UTC` | Time zone for calendar and reminder times, like `Asia/Taipei` |
| `READ_ONLY` | variable | `false` | Set to `true` to offer only the tools that read |
| `ICLOUD_FROM`, `ICLOUD_FROM_NAME` | variable | your address | Send from one of your iCloud aliases, and with a display name |
| `API_TOKEN` | secret | none | Optional: a fixed token of 32+ characters for apps that can send an `Authorization` header but can't sign in with OAuth. Leave it unset unless you need it |
| `STRICT_REDIRECTS` | variable | `false` | Set to `true` to send sign-ins back only to well-known apps, your own device and `ALLOWED_REDIRECT_URIS` |
| `ALLOWED_REDIRECT_URIS` | variable | none | Extra sign-in return addresses to allow, separated by commas |
| `ALLOW_LOCALHOST` | variable | `true` | Set to `false` to stop `localhost` apps from connecting |
| `IMAP_HOST`, `IMAP_PORT`, `SMTP_HOST`, `SMTP_PORT`, `CALDAV_URL`, `CARDDAV_URL` | variable | iCloud's | Point it at another provider's servers (most standard ones work) |
| `SSE` | Durable Object binding | created on deploy | Holds the live event streams of apps that use the older `/sse` transport; nothing is written to disk |
| `STATE` | KV binding | created on deploy | The random signing secret, wrong-try counters, used sign-in codes, and where iCloud keeps your calendars and contacts |

## Tech stack

| Layer | What |
| --- | --- |
| Server | One Cloudflare Worker in plain JavaScript (ES modules); no npm packages at run time |
| iCloud | IMAP and SMTP over Cloudflare's TCP sockets, CalDAV and CardDAV over `fetch` |
| Protocol | MCP over Streamable HTTP (2024-11-05 to 2025-11-25), and the older HTTP+SSE at `/sse` |
| Sign-in | OAuth 2.1 with PKCE; access tokens last 1 hour, refresh tokens 30 days |
| Storage | One KV namespace for a signing secret, sign-in counters and where iCloud keeps your calendars and contacts; one Durable Object for open SSE streams; no mail, events or contacts |
| Tests | `node --test` against fake IMAP, SMTP, CalDAV and CardDAV servers, and the official MCP SDK client |

## How it works

```
your AI app ── /mcp (or /sse) ─► your Worker ── IMAP, SMTP ──────► iCloud Mail
      │                              │       └─ CalDAV, CardDAV ─► Calendars, Reminders, Contacts
      └── sign-in page (OAuth) ──────┘
```

- **Sign-in:** OAuth 2.1 as the MCP authorization spec describes it: PKCE (S256), protected-resource metadata (RFC 9728), authorization server metadata (RFC 8414), dynamic client registration (RFC 7591), client ID metadata documents, resource indicators (RFC 8707), the `iss` response parameter (RFC 9207) and rotating refresh tokens. Public clients only; the client id may come in the form or by HTTP Basic auth. Tokens are signed with a key made from a random secret (created on first use and kept in KV, or `TOKEN_SECRET`) plus your app password, so they need no database and all stop working when either changes. Access tokens last 1 hour, refresh tokens 30 days.
- **Mail:** reading uses `EXAMINE` and `BODY.PEEK`, so it never marks mail as read. Sent mail is kept in Sent Messages. Text in UTF-8, Big5 and other character sets is read correctly.
- **Calendars:** time zones go through `Intl`, and repeating events are expanded.
- **The sign-in page** uses system fonts, inline CSS and inline images only, so opening it loads nothing from any other site.

## Project structure

```
src/
├── index.js, app.js                    the Worker and its routes
├── oauth.js, pages.js                  sign-in, tokens, the sign-in page
├── mcp.js, sse.js, tools.js            the MCP endpoint, the older transport, every tool
├── imap.js, smtp.js, mail.js, mime.js  mail: reading, sending, message text and attachments
├── dav.js, calendar.js, contacts.js    CalDAV and CardDAV
└── ical.js, xml.js, util.js            iCalendar and vCard, XML, helpers
scripts/check-config.mjs                stops a deploy if a secret is in wrangler.toml as plain text
test/                                   node --test, with fake mail and calendar servers
wrangler.toml                           the Worker's settings
```

## Development

Requirements: Node.js 20 or newer.

```sh
npm install
npm test        # against fake IMAP, SMTP, CalDAV and CardDAV servers
npm run dev     # runs it locally; put test secrets in .dev.vars (see .dev.vars.example)
```

## Good to know

- Messages larger than 10 MB are read from their first 2 MB only; the reply says so.
- `send_message` and `save_draft` write plain text. Forwarding attaches the original email whole, so its attachments go along.
- `get_attachment` passes on files up to 5 MB; text files of any size come back as text.
- To change or delete one occurrence of a repeating event, pass the `occurrence` value that `list_events` gives for it; without it, the whole series changes.
- Invitees are shown but never emailed: this server doesn't send calendar invitations.
- Email, events and contacts are written by other people. A message could contain text that tries to give your AI instructions, so the server tells the AI to treat that content as information only. Keep that in mind when you let an AI act on what it reads.
- Cloudflare's free Workers plan is enough for personal use.

## License

[MIT](LICENSE)

---

## 繁體中文

讓你的 AI 助理使用你的 **iCloud 郵件、行事曆、提醒事項和聯絡人**。ChatGPT、Claude、Cursor、VS Code、Gemini CLI 等任何支援遠端 MCP 伺服器的 App 都能用。伺服器架在你自己的免費 Cloudflare 帳號上，Apple 密碼只存在你的 Cloudflare 密鑰裡，不會交給任何人，包括這個專案的作者。

**功能：** 郵件可以在單一或全部資料夾搜尋、閱讀、打開附件（文字、圖片、PDF）、寄信（回覆、全部回覆、副本和密件副本）、轉寄、存成草稿、標記已讀或旗標、移到其他資料夾或垃圾桶；行事曆可以列出（重複活動會展開，也會顯示邀請的人）、新增（可以設定每天、每週、每月或每年重複）、修改、刪除活動，重複活動可以只改或只刪其中一次；提醒事項和聯絡人也都能讀取和修改，聯絡人還能用群組篩選、加入或移出群組。讀信不會把信標成已讀。會寄出、修改或刪除東西的工具都有標示，支援這個標示的 App 用之前會先問你；設定 `READ_ONLY=true` 可以只留下讀取的工具。

**做不到的：** 新版「提醒事項」App（iOS 13 之後升級過的清單）Apple 不透過 CalDAV 分享，所以通常讀不到；「備忘錄」、iCloud 雲碟、照片、尋找、訊息都不支援 App 專用密碼。

**架設步驟：**

1. 到 [account.apple.com](https://account.apple.com) › 登入與安全性 › App 專用密碼，建立一組（例如命名為 `Cloudflare MCP`）並複製下來。
2. 按上方的 **Deploy to Cloudflare**，或用指令 `npx wrangler deploy` 部署。
3. 設定兩個密鑰：`ICLOUD_USERNAME`（你的 iCloud 郵件地址）、`ICLOUD_APP_PASSWORD`（第 1 步的 App 專用密碼）。類型一定要選 Secret，不要用一般文字變數（Plaintext），一般變數的值會直接顯示在後台。可以用 `npx wrangler secret put 名稱`，或在 Cloudflare 後台 Workers & Pages › 你的 Worker › Settings › Variables and Secrets 新增。另外可以加一個一般變數 `DEFAULT_TIMEZONE`，填 `Asia/Taipei`，行事曆時間就會用台灣時間。
4. 在你的 AI App 加入遠端 MCP 伺服器，網址是 `https://你的網址/mcp`（例如 ChatGPT 的開發者模式連接器、Claude 的自訂連接器、VS Code 或 Cursor 的 `mcp.json`，各 App 的設定方式見上方英文說明）。還在用舊版 SSE 傳輸的 App 改用 `https://你的網址/sse`。連接時會打開登入頁，輸入同一組 iCloud 郵件地址和 App 專用密碼，再按 Allow。登入頁會寫出登入後會回到哪個網站或 App，只在你自己發起連接時才按 Allow。要你自己填用戶端 ID 的 App，隨便填一個短名稱、密鑰留空即可；只能在標頭送固定權杖的工具，可以另外設定 `API_TOKEN` 密鑰（32 個字元以上，和 App 專用密碼一樣要保密）。

**想中斷存取：** 到 Apple 帳號撤銷那組 App 專用密碼，所有已連接的 App 都會失去存取。
