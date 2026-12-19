# iCloud Mail MCP

A small MCP server that lets your AI assistant (Claude, or any app that supports remote MCP connectors) **read your iCloud Mail**. You run it on your own free Cloudflare account, so your Apple password never goes to anyone else: it lives as a secret in your Cloudflare account and nowhere else.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/JayPengX/iCloud-MCP)

[繁體中文說明](#繁體中文)

## What it can do

| Tool | What it does |
| --- | --- |
| `list_mailboxes` | Lists your folders with message and unread counts |
| `search_messages` | Finds messages in a folder, newest first: by words, sender, recipient, subject, date range, unread or flagged |
| `read_message` | Reads one message: headers, the body as plain text, and the list of attachments |

It is **read-only**. It never sends, deletes, moves or marks mail as read.

## How it keeps your mail private

- **Your password stays with you.** iCloud Mail is reached over IMAP with an Apple *app-specific password*. You paste it into your own Cloudflare account as a secret. It is not in this code, not in any log, and the author of this project never sees it.
- **Only you can connect.** When an app connects, a sign-in page on your server asks for your *owner passphrase* (a secret you choose). Without it, nobody gets a token, even if they know your server's address.
- **Cutting access is one step.** Change the `OWNER_PASSWORD` secret and every connected app is signed out at once. Or revoke the app-specific password at Apple.
- **Nothing is stored.** Each request opens a fresh connection to iCloud, reads what was asked and closes it. The only things kept (in Cloudflare KV) are a random signing secret, counters of wrong passphrases and used one-time sign-in codes.
- **Tokens can't be used to guess your passphrase.** Every token is signed with your passphrase mixed with that random secret, so someone holding a token (or the public code) can't test passphrase guesses offline.
- **Wrong passphrases are limited** to 10 per hour per network (one IPv4 address, or one IPv6 /64 block). There is no shared limit, so someone guessing from elsewhere can't lock you out.
- **Sign-ins only return to known apps**: Claude (`claude.ai`, `claude.com`) and apps on your own computer (`localhost`). You can allow others with `ALLOWED_REDIRECT_URIS`.

## Set it up (about 10 minutes)

You need an Apple Account with two-factor authentication (needed for app-specific passwords) and a free [Cloudflare](https://dash.cloudflare.com/sign-up) account.

### 1. Make an app-specific password

1. Go to [account.apple.com](https://account.apple.com) and sign in.
2. Open **Sign-In and Security** › **App-Specific Passwords**.
3. Create one and name it something like `Cloudflare MCP`.
4. Copy the password (it looks like `abcd-efgh-ijkl-mnop`). Keep it for step 3. Don't share it with anyone.

### 2. Deploy the Worker

**Option A, the button:** press **Deploy to Cloudflare** above. Cloudflare copies this project into your GitHub account, creates the storage it needs and asks you for the three secrets from step 3 right there.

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

### 3. Add your three secrets

| Secret | What to put in it |
| --- | --- |
| `OWNER_PASSWORD` | A long passphrase that only you know (at least 16 characters; four or more random words works well). You type it when you connect an app. |
| `ICLOUD_USERNAME` | Your iCloud Mail address, like `you@icloud.com` |
| `ICLOUD_APP_PASSWORD` | The app-specific password from step 1 |

From the command line (each command asks you to paste the value, so it never shows on screen or in your shell history):

```sh
npx wrangler secret put OWNER_PASSWORD
npx wrangler secret put ICLOUD_USERNAME
npx wrangler secret put ICLOUD_APP_PASSWORD
```

Or in the Cloudflare dashboard: **Workers & Pages** › your Worker › **Settings** › **Variables and Secrets** › **Add**, choose type **Secret** for each one, then **Deploy**.

Open your server's address in a browser. Every line of the setup checklist should show ✓.

### 4. Connect it to Claude

1. In Claude, open **Customize** › **Connectors** › **Add custom connector** (in some versions it is under **Settings** › **Connectors**).
2. Paste your server's address with `/mcp` at the end, like `https://icloud-mcp.<your-subdomain>.workers.dev/mcp`.
3. Press **Connect**. Your server's sign-in page opens: type your owner passphrase and press **Allow**.

Try asking: *"What unread mail do I have from this week?"*

Other MCP apps work the same way: give them the `/mcp` address and sign in with your passphrase.

## Settings

| Name | Type | Default | What it does |
| --- | --- | --- | --- |
| `OWNER_PASSWORD` | secret | required | Owner passphrase; changing it signs every app out |
| `ICLOUD_USERNAME` | secret | required | iCloud Mail address |
| `ICLOUD_APP_PASSWORD` | secret | required | Apple app-specific password |
| `TOKEN_SECRET` | secret | none | Optional: a random string of 32+ characters to sign tokens with instead of the secret kept in KV; change it to sign every app out |
| `ALLOWED_REDIRECT_URIS` | variable | none | Extra sign-in return addresses to allow, separated by commas |
| `ALLOW_LOCALHOST` | variable | `true` | Set to `false` to stop `localhost` apps from connecting |
| `IMAP_HOST`, `IMAP_PORT` | variable | `imap.mail.me.com`, `993` | Point it at another IMAP server (it works with most) |
| `STATE` | KV binding | created on deploy | The random signing secret, wrong-passphrase counters and used sign-in codes |

## How it works

- `src/oauth.js`: OAuth 2.1 with PKCE and dynamic client registration, which is what Claude's custom connectors use. Tokens are signed with a key made from a random secret (created on first use and kept in KV, or `TOKEN_SECRET`) plus your passphrase, so they need no database and all stop working when either changes. Access tokens last 1 hour, refresh tokens 30 days.
- `src/mcp.js`: the MCP endpoint (Streamable HTTP, JSON responses, no sessions).
- `src/imap.js`: a small IMAP client over Cloudflare's TCP sockets (`cloudflare:sockets`). It opens folders read-only (`EXAMINE`) and uses `BODY.PEEK`, so reading never marks mail as read.
- `src/mime.js`: reads the message text, HTML and attachment names, including Chinese and other non-English mail (UTF-8, Big5 and other character sets).

No npm packages are used at run time.

```sh
npm test        # runs the tests against a fake IMAP server
npm run dev     # runs it locally; put test secrets in .dev.vars (see .dev.vars.example)
```

## Good to know

- Messages larger than 10 MB are read from their first 2 MB only; the reply says so.
- Attachments are listed (name, type, size) but not downloaded.
- Email is written by other people. A message could contain text that tries to give your AI instructions, so the server tells the AI to treat mail as information only. Keep that in mind when you let an AI act on what it reads.
- Cloudflare's free Workers plan is enough for personal use.

## License

MIT

---

## 繁體中文

讓你的 AI 助理（Claude 或任何支援遠端 MCP 連接器的 App）**讀取你的 iCloud 郵件**。伺服器架在你自己的免費 Cloudflare 帳號上，Apple 密碼只存在你的 Cloudflare 密鑰裡，不會交給任何人，包括這個專案的作者。

**功能（唯讀）：** 列出資料夾、搜尋郵件（關鍵字、寄件人、主旨、日期、未讀）、讀取單封郵件的內文和附件清單。不會寄信、刪信、移動信件，也不會把信標成已讀。

**架設步驟：**

1. 到 [account.apple.com](https://account.apple.com) › 登入與安全性 › App 專用密碼，建立一組（例如命名為 `Cloudflare MCP`）並複製下來。
2. 按上方的 **Deploy to Cloudflare**，或用指令 `npx wrangler deploy` 部署。
3. 設定三個密鑰：`OWNER_PASSWORD`（只有你知道的通行密語，至少 16 個字元，建議用四個以上隨機英文單字）、`ICLOUD_USERNAME`（你的 iCloud 郵件地址）、`ICLOUD_APP_PASSWORD`（第 1 步的 App 專用密碼）。可以用 `npx wrangler secret put 名稱`，或在 Cloudflare 後台 Workers & Pages › 你的 Worker › Settings › Variables and Secrets 新增，類型選 Secret。
4. 在 Claude 的 自訂（Customize）› 連接器 › 新增自訂連接器，貼上 `https://你的網址/mcp`，按連接後輸入通行密語並按 Allow。

**想中斷存取：** 改掉 `OWNER_PASSWORD`，所有已連接的 App 會立刻被登出；或到 Apple 帳號撤銷那組 App 專用密碼。
