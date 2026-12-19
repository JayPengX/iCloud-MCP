import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSeq, fetchMap } from '../src/imap.js';
import { mutf7Decode, mutf7Encode, imapDate, internalDate, htmlToText } from '../src/mail.js';
import { Mail } from '../src/tools.js';
import { fakeConnect } from './fake-imap.js';

const env = { ICLOUD_USERNAME: 'owner@example.com', ICLOUD_APP_PASSWORD: 'abcd-efgh-ijkl-mnop' };

test('parses fetch responses with literals and nested lists', () => {
  const s = '* 1 FETCH (UID 7 FLAGS (\\Seen \\Flagged) BODY[HEADER.FIELDS (SUBJECT)] {5}\r\nHi\r\n\r ENVELOPE (NIL "a \\"q\\"" NIL))';
  const seq = parseSeq(s, 2);
  assert.equal(seq[1], 'FETCH');
  const m = fetchMap(seq[2]);
  assert.equal(m.UID, '7');
  assert.deepEqual(m.FLAGS, ['\\Seen', '\\Flagged']);
  assert.equal(m['BODY[HEADER.FIELDS (SUBJECT)]'], 'Hi\r\n\r');
  assert.deepEqual(m.ENVELOPE, [null, 'a "q"', null]);
});

test('modified UTF-7 round trip', () => {
  assert.equal(mutf7Decode('&W3hoIQ-'), '學校');
  assert.equal(mutf7Encode('學校'), '&W3hoIQ-');
  assert.equal(mutf7Decode('A&-B'), 'A&B');
  assert.equal(mutf7Encode('A&B 收件'), 'A&-B &ZTZO9g-');
  assert.equal(mutf7Decode(mutf7Encode('工作/報告 2026')), '工作/報告 2026');
});

test('dates', () => {
  assert.equal(imapDate('2026-01-05'), '5-Jan-2026');
  assert.throws(() => imapDate('yesterday'));
  assert.equal(internalDate('17-Dec-2026 09:30:00 +0800'), '2026-12-17T01:30:00.000Z');
});

test('html to text', () => {
  const t = htmlToText('<style>x{}</style><p>Hi&nbsp;there</p><a href="https://a.example/1">link</a><br>&#25105;');
  assert.equal(t, 'Hi there\nlink (https://a.example/1)\n我');
});

for (const literalPlus of [true, false]) {
  test(`search, read and folders over IMAP (LITERAL+ ${literalPlus})`, async () => {
    const log = [];
    const mail = new Mail(env, fakeConnect({ literalPlus, log }));
    const boxes = await mail.listMailboxes();
    assert.deepEqual(boxes.mailboxes.map((b) => b.name), ['INBOX', 'Sent Messages', '學校']);
    assert.equal(boxes.mailboxes[1].role, 'sent');
    assert.equal(boxes.mailboxes[0].unseen, 1);

    const all = await mail.search({});
    assert.equal(all.total_matches, 2);
    assert.deepEqual(all.messages.map((m) => m.uid), [102, 101]);
    assert.equal(all.messages[1].subject, '會議通知');
    assert.equal(all.messages[1].from, '王小明 <ming@example.com>');
    assert.equal(all.messages[0].unread, true);
    assert.equal(all.messages[0].subject, 'Sale');

    const zh = await mail.search({ text: '開會', mailbox: 'sent' });
    assert.equal(zh.mailbox, 'Sent Messages');
    assert.deepEqual(zh.messages.map((m) => m.uid), [101]);
    assert.ok(log.some((l) => /UID SEARCH CHARSET UTF-8 TEXT "<lit>"/.test(l)));

    const one = await mail.read({ uid: 101 });
    assert.match(one.body, /明天下午三點開會/);
    assert.equal(one.unread, false);

    const two = await mail.read({ uid: 102, mailbox: '學校' });
    assert.equal(two.body_format, 'html converted to text');
    assert.match(two.body, /Hello & welcome\nShop now \(https:\/\/shop.example\/x\)/);
    assert.deepEqual(two.attachments.map((a) => a.filename), ['bill.pdf']);
    assert.ok(log.some((l) => /EXAMINE "&W3hoIQ-"/.test(l)));
    assert.ok(log.every((l) => !/ FETCH .*BODY\[\]/.test(l) || /PEEK/.test(l)), 'never marks mail as read');

    await assert.rejects(mail.search({ mailbox: 'Nope' }), /no folder called "Nope"/);
    await mail.close();
  });
}

test('wrong app password gives a clear error and tries the short user name too', async () => {
  const log = [];
  const mail = new Mail({ ICLOUD_USERNAME: 'example.user@icloud.com', ICLOUD_APP_PASSWORD: 'wrong' }, fakeConnect({ log }));
  await assert.rejects(mail.search({}), /iCloud refused the sign-in/);
  assert.equal(log.filter((l) => /LOGIN/.test(l)).length, 2);
  assert.ok(log.some((l) => /LOGIN "example.user" /.test(l)));
});

test('missing secrets', async () => {
  const mail = new Mail({}, fakeConnect());
  await assert.rejects(mail.search({}), /ICLOUD_USERNAME and ICLOUD_APP_PASSWORD/);
});
