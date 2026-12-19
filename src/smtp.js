// Sending mail through iCloud's SMTP server (smtp.mail.me.com:587, STARTTLS)
// with the app-specific password, plus building the message itself.
import { latin1, te, withTimeout } from './util.js';

export class SmtpError extends Error {}

class LineReader {
  constructor(socket, timeoutMs) {
    this.reader = socket.readable.getReader();
    this.writer = socket.writable.getWriter();
    this.buf = '';
    this.timeoutMs = timeoutMs;
  }
  async line() {
    for (;;) {
      const i = this.buf.indexOf('\r\n');
      if (i >= 0) {
        const l = this.buf.slice(0, i);
        this.buf = this.buf.slice(i + 2);
        return l;
      }
      const { value, done } = await withTimeout(this.reader.read(), this.timeoutMs, 'The mail server took too long to answer');
      if (done) throw new SmtpError('The mail server closed the connection');
      this.buf += latin1(value);
    }
  }
  async reply() {
    const lines = [];
    for (;;) {
      const l = await this.line();
      lines.push(l);
      if (!/^\d{3}-/.test(l)) break;
    }
    return { code: Number(lines[lines.length - 1].slice(0, 3)), text: lines.map((l) => l.slice(4)).join(' ') };
  }
  async send(text) {
    await withTimeout(this.writer.write(typeof text === 'string' ? te.encode(text) : text), this.timeoutMs, 'Writing to the mail server timed out');
  }
  release() {
    try {
      this.reader.releaseLock();
      this.writer.releaseLock();
    } catch {}
  }
}

async function expect(rd, codes, what) {
  const r = await rd.reply();
  if (!codes.includes(r.code)) throw new SmtpError(`The mail server refused ${what}: ${r.code} ${r.text.slice(0, 200)}`);
  return r;
}

export async function sendSmtp({ connect, host = 'smtp.mail.me.com', port = 587, user, pass, from, rcpts, data, timeoutMs = 30000 }) {
  let socket = connect({ hostname: host, port }, { secureTransport: 'starttls', allowHalfOpen: false });
  let rd = new LineReader(socket, timeoutMs);
  try {
    try {
      await expect(rd, [220], 'the connection');
    } catch (e) {
      throw new SmtpError(`Could not reach the mail server ${host}:${port} (${e?.message || e})`);
    }
    await rd.send('EHLO icloud-mcp\r\n');
    await expect(rd, [250], 'EHLO');
    await rd.send('STARTTLS\r\n');
    await expect(rd, [220], 'STARTTLS');
    rd.release();
    socket = socket.startTls();
    rd = new LineReader(socket, timeoutMs);
    await rd.send('EHLO icloud-mcp\r\n');
    await expect(rd, [250], 'EHLO');
    const plain = btoa(latin1(te.encode(`\u0000${user}\u0000${pass}`)));
    await rd.send(`AUTH PLAIN ${plain}\r\n`);
    const auth = await rd.reply();
    if (auth.code !== 235) throw new SmtpError('iCloud refused the sign-in for sending mail. Check ICLOUD_USERNAME and ICLOUD_APP_PASSWORD.');
    await rd.send(`MAIL FROM:<${from}>\r\n`);
    await expect(rd, [250], 'the sender address');
    for (const r of rcpts) {
      await rd.send(`RCPT TO:<${r}>\r\n`);
      await expect(rd, [250, 251], `the recipient ${r}`);
    }
    await rd.send('DATA\r\n');
    await expect(rd, [354], 'the message');
    await rd.send(dotStuff(data));
    await rd.send('\r\n.\r\n');
    const done = await expect(rd, [250], 'the message');
    try {
      await rd.send('QUIT\r\n');
    } catch {}
    return done.text;
  } finally {
    try {
      await socket.close();
    } catch {}
  }
}

// SMTP ends a message with a line holding only "."; double any line that starts with one.
export function dotStuff(bytes) {
  const out = [];
  let lineStart = true;
  for (const b of bytes) {
    if (lineStart && b === 0x2e) out.push(0x2e);
    out.push(b);
    lineStart = b === 0x0a;
  }
  return new Uint8Array(out);
}

// ---------- building a message ----------

const ADDRESS = /^[^\s@<>(),;:"[\]\\]+@[^\s@<>(),;:"[\]\\]+\.[^\s@<>(),;:"[\]\\]+$/;

export function checkAddresses(list, field) {
  const out = (list || []).map((a) => String(a).trim()).filter(Boolean);
  for (const a of out) if (!ADDRESS.test(a)) throw new Error(`"${a}" in ${field} is not an email address`);
  return out;
}

function encodeWord(s) {
  if (/^[\x20-\x7e]*$/.test(s)) return s;
  // Encode in chunks so each encoded word stays under the line limit.
  const out = [];
  let chunk = '';
  for (const ch of s) {
    if (te.encode(chunk + ch).length > 45) {
      out.push(chunk);
      chunk = '';
    }
    chunk += ch;
  }
  if (chunk) out.push(chunk);
  return out.map((c) => `=?UTF-8?B?${btoa(latin1(te.encode(c)))}?=`).join('\r\n ');
}

function b64Lines(bytes) {
  const all = btoa(latin1(bytes));
  return all.match(/.{1,76}/g)?.join('\r\n') || '';
}

function rfc2822Date(d = new Date()) {
  return d.toUTCString().replace('GMT', '+0000');
}

export function buildMessage({ from, fromName, to, cc, bcc, subject, body, inReplyTo, references, messageId, attachRfc822, attachName }) {
  const headers = [
    `Date: ${rfc2822Date()}`,
    `From: ${fromName ? `${encodeWord(fromName)} <${from}>` : from}`,
    to.length ? `To: ${to.join(', ')}` : 'To: undisclosed-recipients:;',
    cc?.length ? `Cc: ${cc.join(', ')}` : null,
    // Only drafts keep Bcc in the message; sent mail never shows it.
    bcc?.length ? `Bcc: ${bcc.join(', ')}` : null,
    `Subject: ${encodeWord(String(subject || '').replace(/[\r\n]+/g, ' '))}`,
    `Message-ID: ${messageId}`,
    inReplyTo ? `In-Reply-To: ${inReplyTo}` : null,
    references ? `References: ${references}` : null,
    'MIME-Version: 1.0',
    'X-Mailer: icloud-mcp',
  ].filter(Boolean);
  const text = b64Lines(te.encode(String(body || '').replace(/\r?\n/g, '\r\n')));
  if (!attachRfc822) {
    headers.push('Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64');
    return te.encode(headers.join('\r\n') + '\r\n\r\n' + text + '\r\n');
  }
  const boundary = `=_icloud_mcp_${Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => b.toString(16).padStart(2, '0')).join('')}`;
  headers.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);
  const original = String(attachRfc822).replace(/\r?\n/g, '\r\n');
  const head =
    headers.join('\r\n') +
    `\r\n\r\n--${boundary}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${text}\r\n` +
    `--${boundary}\r\nContent-Type: message/rfc822; name="${encodeWord(attachName || 'message.eml')}"\r\nContent-Disposition: attachment; filename="${encodeWord(attachName || 'message.eml')}"\r\nContent-Transfer-Encoding: 8bit\r\n\r\n`;
  const tail = `\r\n--${boundary}--\r\n`;
  // The original is a binary string (one char per byte); keep its bytes as they are.
  const orig = new Uint8Array(original.length);
  for (let i = 0; i < original.length; i++) orig[i] = original.charCodeAt(i) & 0xff;
  const a = te.encode(head);
  const b = te.encode(tail);
  const out = new Uint8Array(a.length + orig.length + b.length);
  out.set(a, 0);
  out.set(orig, a.length);
  out.set(b, a.length + orig.length);
  return out;
}

export function newMessageId(from) {
  const domain = String(from).split('@')[1] || 'icloud.com';
  const r = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
  return `<${Date.now().toString(36)}.${r}@${domain}>`;
}
