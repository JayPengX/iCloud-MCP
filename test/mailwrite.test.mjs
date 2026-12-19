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

test('reply all: adds everyone on the original except the owner', async () => {
  const log = [];
  const mail = new Mail(env, fakeConnect({ smtp: fakeSmtp(log) }));
  const r = await mail.send({ body: 'Thanks all', reply_to_uid: 103, reply_all: true });
  assert.deepEqual(r.to, ['ann@example.com', 'bob@example.com']);
  assert.deepEqual(r.cc, ['carol@example.com']);
  assert.equal(r.subject, 'Re: Trip notes');
  const rcpts = log.filter((l) => typeof l === 'string' && l.startsWith('RCPT TO'));
  assert.equal(rcpts.length, 3);
  assert.ok(!rcpts.some((l) => /owner@/.test(l)), 'never mails the owner back');
  await assert.rejects(mail.send({ body: 'x', reply_all: true, to: ['a@example.com'] }), /reply_all needs reply_to_uid/);
  await mail.close();
});

test('forward: attaches the original whole and keeps the note on top', async () => {
  const log = [];
  const mail = new Mail(env, fakeConnect({ smtp: fakeSmtp(log) }));
  const r = await mail.forward({ uid: 103, to: ['dana@example.com'], note: 'FYI' });
  assert.equal(r.forwarded, true);
  assert.equal(r.subject, 'Fwd: Trip notes');
  const data = log.find((l) => l.data).data;
  assert.match(data, /Content-Type: multipart\/mixed/);
  assert.match(data, /Content-Type: message\/rfc822/);
  assert.match(data, /filename="Trip notes\.eml"/);
  assert.match(data, /Message-ID: <t3@example.com>/, 'original headers travel inside the attachment');
  await mail.close();
});

test('save a draft: goes to Drafts with the Draft flag and nothing is sent', async () => {
  const log = [];
  const state = { appended: [], sentIds: [] };
  const mail = new Mail(env, fakeConnect({ smtp: fakeSmtp(log), state, extraBoxes: true }));
  const r = await mail.saveDraft({ to: ['ming@example.com'], bcc: ['me2@example.com'], subject: 'Plan', body: 'Draft text' });
  assert.equal(r.saved, true);
  assert.equal(r.mailbox, 'Drafts');
  assert.equal(log.length, 0, 'no SMTP traffic');
  assert.match(state.appended[0], /^APPEND "?Drafts"? \(\\Draft \\Seen\)/);
  const empty = await mail.saveDraft({ body: 'Just notes' });
  assert.equal(empty.saved, true, 'recipients are optional for a draft');
  await mail.close();
});

test('search every folder: skips trash, labels each hit with its folder', async () => {
  const log = [];
  const mail = new Mail(env, fakeConnect({ log, extraBoxes: true }));
  const r = await mail.search({ mailbox: 'all', limit: 5 });
  assert.equal(r.mailbox, 'all');
  assert.ok(!r.searched.includes('Deleted Messages'));
  assert.ok(r.searched.includes('學校') && r.searched.includes('Drafts'));
  assert.ok(r.messages.every((m) => m.mailbox));
  assert.ok(r.messages.length <= 5);
  for (let i = 1; i < r.messages.length; i++) assert.ok(r.messages[i - 1].date >= r.messages[i].date, 'newest first');
  const withTrash = await mail.search({ mailbox: 'all', include_trash: true });
  assert.ok(withTrash.searched.includes('Deleted Messages'));
  await mail.close();
});

test('attachments: text decoded from its charset, pictures as images, others as files', async () => {
  const mail = new Mail(env, fakeConnect());
  const msg = await mail.read({ uid: 103 });
  assert.deepEqual(msg.attachments.map((a) => a.index), [1, 2]);
  const csv = await mail.attachment({ uid: 103, index: 1 });
  assert.equal(csv.text, '中文');
  const png = await mail.attachment({ uid: 103, index: 2 });
  assert.equal(png.__content[0].type, 'image');
  assert.equal(png.__content[0].mimeType, 'image/png');
  assert.equal(png.__content[0].data, 'iVBORw0KGgo=');
  const pdf = await mail.attachment({ uid: 102, index: 1 });
  assert.equal(pdf.__content[0].type, 'resource');
  assert.equal(pdf.__content[0].resource.blob, 'JVBERi0xLjQK');
  await assert.rejects(mail.attachment({ uid: 103, index: 9 }), /attachments 1 to 2/);
  await mail.close();
});
