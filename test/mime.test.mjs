import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMime, decodeWords, parseParams } from '../src/mime.js';

const bin = (s) => Array.from(new TextEncoder().encode(s), (b) => String.fromCharCode(b)).join('');

test('encoded words', () => {
  assert.equal(decodeWords('=?UTF-8?B?5pyD6K2w?= =?UTF-8?Q?=E9=80=9A=E7=9F=A5?= ok'), '會議通知 ok');
  assert.equal(decodeWords('=?big5?B?pKSk5Q==?='), '中文');
  assert.equal(decodeWords('plain'), 'plain');
});

test('RFC 2231 parameters', () => {
  const p = parseParams(`attachment; filename*0*=UTF-8''%E5%A0%B1; filename*1*=%E5%91%8A.pdf`);
  assert.equal(p.value, 'attachment');
  assert.equal(p.params.filename, '報告.pdf');
  assert.equal(parseParams('text/plain; charset="big5"').params.charset, 'big5');
});

test('alternative + related + attachments + quoted-printable', () => {
  const raw = bin(
    [
      'Content-Type: multipart/mixed; boundary="m"',
      '',
      '--m',
      'Content-Type: multipart/alternative; boundary="a"',
      '',
      '--a',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      '=E4=BD=A0=E5=A5=BD, soft=',
      'break',
      '--a',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>你好</p>',
      '--a--',
      '--m',
      'Content-Type: image/png; name="=?UTF-8?B?5ZyW?=.png"',
      'Content-Disposition: inline',
      'Content-Transfer-Encoding: base64',
      '',
      'iVBORw0KGgo=',
      '--m',
      'Content-Type: text/csv; name=data.csv',
      'Content-Disposition: attachment; filename=data.csv',
      '',
      'a,b',
      '--m--',
      '',
    ].join('\r\n'),
  );
  const r = parseMime(raw);
  assert.equal(r.text, '你好, softbreak');
  assert.equal(r.html, '<p>你好</p>');
  assert.deepEqual(
    r.attachments.map((a) => [a.filename, a.mime_type, a.size, a.inline]),
    [
      ['圖.png', 'image/png', 8, true],
      ['data.csv', 'text/csv', 3, undefined],
    ],
  );
});

test('single-part big5 body', () => {
  const big5 = String.fromCharCode(0xa4, 0xa4, 0xa4, 0xe5); // 中文
  const r = parseMime('Content-Type: text/plain; charset=big5\r\n\r\n' + big5);
  assert.equal(r.text, '中文');
});
