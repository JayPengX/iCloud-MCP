import test from 'node:test';
import assert from 'node:assert/strict';
import { Contacts, parseVcard, describeCard } from '../src/contacts.js';
import { fakeDav } from './fake-dav.js';

const env = { ICLOUD_USERNAME: 'owner@example.com', ICLOUD_APP_PASSWORD: 'abcd-efgh-ijkl-mnop' };

test('vCard reading: labels, escapes, structured fields', () => {
  const card = parseVcard(
    'BEGIN:VCARD\r\nVERSION:3.0\r\nN:王;小明;;;\r\nFN:王小明\r\nORG:建國中學;\r\nitem1.EMAIL;type=INTERNET;type=pref:ming@example.com\r\nitem1.X-ABLabel:_$!<Other>!$_\r\nTEL;type=CELL;type=VOICE:0912-345-678\r\nNOTE:第一行\\n第二行\\, 好\r\nADR;type=HOME:;;忠孝東路 1 號;台北市;;100;台灣\r\nBDAY:2008-05-17\r\nEND:VCARD\r\n',
  );
  const c = describeCard(card, 'x');
  assert.equal(c.name, '王小明');
  assert.equal(c.first_name, '小明');
  assert.equal(c.organization, '建國中學');
  assert.deepEqual(c.emails, [{ value: 'ming@example.com', label: 'other' }]);
  assert.deepEqual(c.phones, [{ value: '0912-345-678', label: 'cell' }]);
  assert.equal(c.note, '第一行\n第二行, 好');
  assert.equal(c.addresses[0].value, '忠孝東路 1 號, 台北市, 100, 台灣');
  assert.equal(c.birthday, '2008-05-17');
});

test('contacts: search, create, update keeps other fields, delete; groups are hidden', async () => {
  const store = new Map();
  store.set('/123/carddavhome/card/a.vcf', { etag: '"1"', data: 'BEGIN:VCARD\r\nVERSION:3.0\r\nUID:a\r\nN:Chen;Amy;;;\r\nFN:Amy Chen\r\nTEL;type=CELL:+886 912 000 111\r\nPHOTO;ENCODING=b;TYPE=JPEG:AAAA\r\nEND:VCARD\r\n' });
  store.set('/123/carddavhome/card/g.vcf', { etag: '"2"', data: 'BEGIN:VCARD\r\nVERSION:3.0\r\nUID:g\r\nFN:Class 3-1\r\nX-ADDRESSBOOKSERVER-KIND:group\r\nEND:VCARD\r\n' });
  const c = new Contacts(env, { fetch: fakeDav({ kind: 'carddav', store }) });
  let s = await c.search({});
  assert.deepEqual(s.contacts.map((x) => x.name), ['Amy Chen']);
  s = await c.search({ query: '0912000111' });
  assert.equal(s.total, 1, 'phone digits match whatever the spacing');

  const made = await c.create({ first_name: '小明', last_name: '王', emails: [{ value: 'ming@example.com', label: 'work' }], phones: [{ value: '0912-345-678' }] });
  assert.equal(made.name, '小明 王');
  const raw = store.get(new URL(made.id).pathname).data;
  assert.match(raw, /^BEGIN:VCARD\r\nVERSION:3.0\r\n/);
  assert.match(raw, /EMAIL;type=INTERNET;type=WORK;type=pref:ming@example.com/);
  assert.match(raw, /TEL;type=CELL;type=VOICE;type=pref:0912-345-678/);

  const id = 'https://p01-contacts.icloud.com/123/carddavhome/card/a.vcf';
  const up = await c.update({ id, organization: 'Orbit', note: 'Met at 班聯會' });
  assert.equal(up.name, 'Amy Chen');
  assert.equal(up.organization, 'Orbit');
  assert.match(store.get('/123/carddavhome/card/a.vcf').data, /PHOTO;ENCODING=b;TYPE=JPEG:AAAA/, 'untouched fields stay');
  assert.equal((await c.get({ id })).phones[0].value, '+886 912 000 111');

  const del = await c.remove({ id });
  assert.equal(del.name, 'Amy Chen');
  assert.equal(store.has('/123/carddavhome/card/a.vcf'), false);
  await assert.rejects(c.get({ id: 'https://evil.example/a.vcf' }), /not a contact id/);
  await assert.rejects(c.create({ note: 'x' }), /at least a first name/);
});

test('contact change and delete work with odd iCloud ETags', async () => {
  for (const etagMode of ['weak', 'stale', 'never']) {
    const store = new Map();
    const c = new Contacts(env, { fetch: fakeDav({ kind: 'carddav', store, etagMode }) });
    const made = await c.create({ first_name: 'Test' });
    assert.equal((await c.update({ id: made.id, organization: 'X' })).organization, 'X', etagMode);
    assert.equal((await c.remove({ id: made.id })).deleted, true, etagMode);
    assert.equal(store.size, 0, etagMode);
  }
});

test('contact groups: list with counts, filter search, add and remove members', async () => {
  const store = new Map();
  const card = (uid, fn) => ({ etag: `"${uid}"`, data: `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:${uid}\r\nFN:${fn}\r\nEND:VCARD\r\n` });
  store.set('/123/carddavhome/card/a.vcf', card('A-1', 'Amy Chen'));
  store.set('/123/carddavhome/card/b.vcf', card('B-2', 'Ben Lin'));
  store.set('/123/carddavhome/card/c.vcf', card('C-3', 'Cara Wu'));
  store.set('/123/carddavhome/card/g.vcf', {
    etag: '"g"',
    data: 'BEGIN:VCARD\r\nVERSION:3.0\r\nUID:g\r\nFN:班聯會\r\nN:班聯會;;;;\r\nX-ADDRESSBOOKSERVER-KIND:group\r\nX-ADDRESSBOOKSERVER-MEMBER:urn:uuid:A-1\r\nX-ADDRESSBOOKSERVER-MEMBER:urn:uuid:B-2\r\nX-ADDRESSBOOKSERVER-MEMBER:urn:uuid:gone\r\nEND:VCARD\r\n',
  });
  const c = new Contacts(env, { fetch: fakeDav({ kind: 'carddav', store }) });
  const base = 'https://p01-contacts.icloud.com/123/carddavhome/card/';
  assert.deepEqual((await c.listGroups()).groups, [{ id: `${base}g.vcf`, name: '班聯會', contacts: 2 }]);
  assert.deepEqual((await c.search({ group: '班聯會' })).contacts.map((x) => x.name), ['Amy Chen', 'Ben Lin']);
  assert.deepEqual((await c.search({ group: '班聯會', query: 'ben' })).contacts.map((x) => x.name), ['Ben Lin']);

  const r = await c.changeGroup({ group: '班聯會', add: [`${base}c.vcf`, `${base}a.vcf`], remove: [`${base}b.vcf`] });
  assert.deepEqual([r.added, r.removed], [1, 1]);
  assert.deepEqual((await c.search({ group: `${base}g.vcf` })).contacts.map((x) => x.name), ['Amy Chen', 'Cara Wu']);
  assert.ok(store.has('/123/carddavhome/card/b.vcf'), 'the contact itself stays');
  assert.match(store.get('/123/carddavhome/card/g.vcf').data, /X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:gone/, 'unknown members are left alone');
  await assert.rejects(c.search({ group: 'Nope' }), /No contact group "Nope". Groups: 班聯會/);
});
