import test from 'node:test';
import assert from 'node:assert/strict';
import { Mail } from '../src/tools.js';
import { fakeConnect } from './fake-imap.js';

const env = { ICLOUD_USERNAME: 'owner@example.com', ICLOUD_APP_PASSWORD: 'abcd-efgh-ijkl-mnop' };
const bin = (bytes) => Array.from(bytes, (b) => String.fromCharCode(b)).join('');

// A fake SMTP server behind connect(); startTls() returns a fresh socket on the same script.
function fakeSmtp(log, { refuseRcpt } = {}) {
  return () => {
    let push;
    let tls = false;
    let inData = false;
    let data = '';
    const make = () => {
      const readable = new ReadableStream({ start(c) { push = (s) => c.enqueue(new TextEncoder().encode(s)); } });
      let buf = '';
      const writable = new WritableStream({
        write(chunk) {
          buf += bin(chunk);
          for (;;) {
            if (inData) {
              const end = buf.indexOf('\r\n.\r\n');
              if (end < 0) return;
              data += buf.slice(0, end);
              buf = buf.slice(end + 5);
              inData = false;
              log.push({ data });
              push('250 2.0.0 queued\r\n');
              continue;
            }
            const i = buf.indexOf('\r\n');
            if (i < 0) return;
            const line = buf.slice(0, i);
            buf = buf.slice(i + 2);
            log.push(line);
            if (/^EHLO/.test(line)) push(`250-smtp.example\r\n250-${tls ? 'AUTH PLAIN LOGIN' : 'STARTTLS'}\r\n250 8BITMIME\r\n`);
            else if (line === 'STARTTLS') push('220 go ahead\r\n');
            else if (/^AUTH PLAIN /.test(line)) push(atob(line.slice(11)) === '\0owner@example.com\0abcd-efgh-ijkl-mnop' ? '235 ok\r\n' : '535 no\r\n');
            else if (/^MAIL FROM/.test(line)) push('250 ok\r\n');
            else if (/^RCPT TO/.test(line)) push(refuseRcpt && line.includes(refuseRcpt) ? '550 no such user\r\n' : '250 ok\r\n');
            else if (line === 'DATA') {
              inData = true;
              push('354 send\r\n');
            } else if (line === 'QUIT') push('221 bye\r\n');
          }
        },
      });
      return { readable, writable, close: async () => {} };
    };
    const first = make();
    queueMicrotask(() => push('220 smtp.example ESMTP\r\n'));
    first.startTls = () => {
      tls = true;
      return make();
    };
    return first;
  };
}

test('send a reply: threads, encodes and keeps a copy in Sent', async () => {
  const log = [];
  const state = { appended: [], sentIds: [] };
  const mail = new Mail(env, fakeConnect({ smtp: fakeSmtp(log), state }));
  const r = await mail.send({ to: ['ming@example.com'], bcc: ['hidden@example.com'], body: '好的，明天見。\n.\nJay', reply_to_uid: 101 });
  assert.equal(r.sent, true);
  assert.equal(r.subject, 'Re: 會議通知');
  assert.equal(r.sent_copy, 'added');
  assert.ok(log.includes('RCPT TO:<ming@example.com>') && log.includes('RCPT TO:<hidden@example.com>'));
  const data = log.find((l) => l.data).data;
  assert.match(data, /In-Reply-To: <a1@example.com>/);
  assert.match(data, /References: <r0@example.com> <a1@example.com>/);
  assert.match(data, /Subject: =\?UTF-8\?B\?/);
  assert.doesNotMatch(data, /hidden@example.com/, 'Bcc never appears in the message');
  const body = new TextDecoder().decode(Uint8Array.from(atob(data.split('\r\n\r\n')[1].replace(/\r\n/g, '')), (c) => c.charCodeAt(0)));
  assert.equal(body, '好的，明天見。\r\n.\r\nJay');
  assert.equal(state.appended.length, 1);
  assert.match(state.appended[0], /APPEND "Sent Messages" \(\\Seen\)/);
  await mail.close();
});

test('send: iCloud already filed the copy, refused recipient, bad address', async () => {
  const log = [];
  const state = { appended: [], sentIds: [] };
  const conn = fakeConnect({ smtp: fakeSmtp(log, { refuseRcpt: 'nobody@' }), state });
  const mail = new Mail(env, conn);
  const orig = Mail.prototype.keepCopy;
  await assert.rejects(mail.send({ to: ['not an address'], body: 'x' }), /not an email address/);
  await assert.rejects(mail.send({ to: ['nobody@example.com'], body: 'x' }), /refused the recipient nobody@example.com/);
  mail.keepCopy = async (id, data) => {
    state.sentIds.push(id);
    return orig.call(mail, id, data);
  };
  const r = await mail.send({ to: ['a@example.com'], subject: 'Hi', body: 'x' });
  assert.equal(r.sent_copy, 'filed by iCloud');
  assert.equal(state.appended.length, 0);
  await mail.close();
});

test('mark and move', async () => {
  const log = [];
  const mail = new Mail(env, fakeConnect({ log }));
  const m = await mail.mark({ uids: [101, 102], read: false, flagged: true });
  assert.deepEqual(m.uids, [101, 102]);
  assert.ok(log.some((l) => /SELECT "INBOX"|SELECT INBOX/.test(l)));
  assert.ok(log.some((l) => /UID STORE 101,102 -FLAGS.SILENT \(\\Seen\)/.test(l)));
  assert.ok(log.some((l) => /UID STORE 101,102 \+FLAGS.SILENT \(\\Flagged\)/.test(l)));
  const mv = await mail.move({ uids: [101, 999], to: '學校' });
  assert.equal(mv.moved, 1);
  assert.deepEqual(mv.not_found, [999]);
  assert.ok(log.some((l) => /UID MOVE 101 "&W3hoIQ-"/.test(l)));
  await assert.rejects(mail.move({ uids: [101], to: 'trash' }), /no folder called "trash"/);
  await mail.close();
});

test('counting folders survives a folder that never answers', async () => {
  const mail = new Mail({ ...env, IMAP_TIMEOUT_MS: '200' }, fakeConnect({ hangStatus: 'Sent' }));
  const r = await mail.listMailboxes();
  assert.equal(r.mailboxes.length, 3);
  assert.equal(r.mailboxes[0].messages, 2);
  assert.equal(r.mailboxes[1].messages, undefined);
  assert.match(r.note, /stopped answering/);
  // the next call reconnects instead of reusing the stuck connection
  const s = await mail.search({});
  assert.equal(s.total_matches, 2);
  await mail.close();
});
