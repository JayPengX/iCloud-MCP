import test from 'node:test';
import assert from 'node:assert/strict';
import { Calendars } from '../src/calendar.js';
import { occurrences, readTime, zonedToUtc, formatInZone, foldLine, parseIcs, serialize } from '../src/ical.js';
import { fakeDav } from './fake-dav.js';

const env = { ICLOUD_USERNAME: 'owner@example.com', ICLOUD_APP_PASSWORD: 'abcd-efgh-ijkl-mnop', DEFAULT_TIMEZONE: 'Asia/Taipei' };
const D = (s) => Date.parse(s);

test('time zones', () => {
  assert.equal(zonedToUtc(2026, 12, 20, 10, 0, 0, 'Asia/Taipei'), D('2026-12-20T02:00:00Z'));
  assert.equal(formatInZone(D('2026-12-20T02:00:00Z'), 'Asia/Taipei'), '2026-12-20T10:00:00+08:00');
  // New York, across the March DST change
  assert.equal(zonedToUtc(2026, 3, 9, 9, 0, 0, 'America/New_York'), D('2026-03-09T13:00:00Z'));
  assert.equal(readTime({ name: 'DTSTART', params: ';TZID=Asia/Taipei', value: '20261220T100000' }).ms, D('2026-12-20T02:00:00Z'));
});

test('repeating rules', () => {
  const start = readTime({ params: ';TZID=America/New_York', value: '20260302T090000' });
  const weekly = occurrences(start, 'FREQ=WEEKLY;BYDAY=MO,WE', [D('2026-03-04T14:00:00Z')], D('2026-03-01T00:00:00Z'), D('2026-03-12T00:00:00Z'), 'UTC');
  assert.deepEqual(weekly.map((x) => new Date(x).toISOString()), ['2026-03-02T14:00:00.000Z', '2026-03-09T13:00:00.000Z', '2026-03-11T13:00:00.000Z']);
  const monthly = occurrences(readTime({ params: '', value: '20260131T080000Z' }), 'FREQ=MONTHLY;COUNT=3', [], 0, D('2027-01-01T00:00:00Z'), 'UTC');
  assert.deepEqual(monthly.map((x) => new Date(x).toISOString().slice(0, 10)), ['2026-01-31', '2026-03-31', '2026-05-31'], 'months without a 31st are skipped, not counted');
  const daily = occurrences(readTime({ params: ';VALUE=DATE', value: '20261220' }), 'FREQ=DAILY;UNTIL=20261222', [], 0, D('2027-01-01T00:00:00Z'), 'UTC');
  assert.equal(daily.length, 3);
});

test('folding keeps characters whole and round-trips', () => {
  const long = 'DESCRIPTION:' + '中文'.repeat(40);
  const folded = foldLine(long);
  for (const l of folded.split('\r\n')) assert.ok(new TextEncoder().encode(l).length <= 75);
  const ics = parseIcs(`BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\n${folded}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`);
  assert.equal(ics.children[0].children[0].props[0].value, '中文'.repeat(40));
  assert.match(serialize(ics), /^BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDESCRIPTION:/);
});

test('calendars: discovery, events with repeats, create, update, delete', async () => {
  const store = new Map();
  store.set('/123/calendars/home/class.ics', {
    etag: '"x1"',
    data: 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:class\r\nDTSTART;TZID=Asia/Taipei:20261214T080000\r\nDTEND;TZID=Asia/Taipei:20261214T085000\r\nRRULE:FREQ=WEEKLY;BYDAY=MO\r\nEXDATE;TZID=Asia/Taipei:20261228T080000\r\nSUMMARY:英文課\r\nLOCATION:教室 201\\, 二樓\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n',
  });
  store.set('/123/calendars/home/trip.ics', {
    etag: '"x2"',
    data: 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:trip\r\nDTSTART;VALUE=DATE:20261224\r\nDTEND;VALUE=DATE:20261226\r\nSUMMARY:Trip\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n',
  });
  const log = [];
  const cal = new Calendars(env, { fetch: fakeDav({ store, log }) });
  const list = await cal.listCalendars();
  assert.deepEqual(list.calendars.map((c) => [c.name, c.events, c.reminders, c.read_only]), [
    ['個人', true, false, false],
    ['Work', true, false, true],
    ['Reminders', false, true, false],
  ]);
  const ev = await cal.listEvents({ start: '2026-12-20', end: '2027-01-10' });
  assert.deepEqual(ev.events.map((e) => [e.title, e.start]), [
    ['英文課', '2026-12-21T08:00:00+08:00'],
    ['Trip', '2026-12-24'],
    ['英文課', '2027-01-04T08:00:00+08:00'],
  ]);
  assert.equal(ev.events[0].location, '教室 201, 二樓');
  assert.equal(ev.events[1].end, '2026-12-25');
  assert.ok(log.some((l) => l.startsWith('PROPFIND https://p01-caldav.icloud.com/123/principal/')), 'follows the redirect with sign-in kept');

  const created = await cal.createEvent({ title: '社團; 會議', start: '2026-12-22T15:00', location: '圖書館', alert_minutes_before: 10 });
  assert.equal(created.calendar, '個人');
  assert.equal(created.start, '2026-12-22T15:00:00+08:00');
  assert.equal(created.end, '2026-12-22T16:00:00+08:00');
  const stored = store.get(new URL(created.id).pathname).data;
  assert.match(stored, /SUMMARY:社團\\; 會議/);
  assert.match(stored, /DTSTART:20261222T070000Z/);
  assert.match(stored, /TRIGGER:-PT10M/);
  await assert.rejects(cal.createEvent({ title: 'x', start: '2026-12-22T15:00', calendar: 'Work' }), /read-only/);

  const upd = await cal.updateEvent({ id: created.id, start: '2026-12-22T16:00', notes: '帶筆電' });
  assert.equal(upd.end, '2026-12-22T17:00:00+08:00', 'keeps the length when only the start moves');
  assert.match(store.get(new URL(created.id).pathname).data, /SEQUENCE:1/);
  const del = await cal.deleteObject({ id: created.id }, 'VEVENT');
  assert.equal(del.title, '社團; 會議');
  assert.equal(store.has(new URL(created.id).pathname), false);
  await assert.rejects(cal.updateEvent({ id: 'https://evil.example/x.ics' }), /does not belong/);
});

test('reminders: list, create, complete; and a clear message when iCloud shares none', async () => {
  const store = new Map();
  const cal = new Calendars(env, { fetch: fakeDav({ store }) });
  const r = await cal.createReminder({ title: '交學習歷程', due: '2026-12-31', priority: 'high' });
  assert.equal(r.list, 'Reminders');
  let list = await cal.listReminders({});
  assert.deepEqual(list.reminders.map((x) => [x.title, x.due, x.priority]), [['交學習歷程', '2026-12-31', 'high']]);
  await cal.updateReminder({ id: r.id, completed: true });
  list = await cal.listReminders({});
  assert.equal(list.total, 0);
  list = await cal.listReminders({ include_completed: true });
  assert.equal(list.reminders[0].completed, true);

  const none = new Calendars(env, { fetch: fakeDav({ collections: [{ href: '/123/calendars/home/', name: 'Home', comps: ['VEVENT'] }] }) });
  await assert.rejects(none.listReminders({}), /newer Reminders app/);
});

test('change and delete work whatever ETag iCloud hands out, but never overwrite a real change', async () => {
  for (const etagMode of ['weak', 'stale', 'bare', 'never']) {
    const store = new Map();
    const cal = new Calendars(env, { fetch: fakeDav({ store, etagMode }) });
    const ev = await cal.createEvent({ title: 'test', start: '2026-12-21T12:00' });
    const up = await cal.updateEvent({ id: ev.id, title: 'test 2' });
    assert.equal(up.title, 'test 2', etagMode);
    const r = await cal.createReminder({ title: 'r' });
    assert.equal((await cal.updateReminder({ id: r.id, completed: true })).completed, true, etagMode);
    await cal.deleteObject({ id: r.id }, 'VTODO');
    const del = await cal.deleteObject({ id: ev.id }, 'VEVENT');
    assert.equal(del.deleted, true, etagMode);
    assert.equal(store.size, 0, etagMode);
  }
  // Changed on the phone between our read and our write: refuse, keep the phone's version.
  const store = new Map();
  let bump = false;
  const cal = new Calendars(env, {
    fetch: fakeDav({
      store,
      beforeWrite: (path, s) => {
        const o = s.get(path);
        if (bump && o) s.set(path, { data: o.data.replace('SUMMARY:mine', 'SUMMARY:phone').replace('END:VEVENT', `X-EDIT:${Math.random()}\r\nEND:VEVENT`), etag: `"phone${Math.random()}"` });
        bump = false;
      },
    }),
  });
  const ev = await cal.createEvent({ title: 'mine', start: '2026-12-21T12:00' });
  bump = true;
  await assert.rejects(cal.updateEvent({ id: ev.id, title: 'overwrite' }), /changed on another device/);
  assert.match(store.get(new URL(ev.id).pathname).data, /SUMMARY:phone/);
  bump = true;
  await assert.rejects(cal.deleteObject({ id: ev.id }, 'VEVENT'), /changed on another device/);
  assert.equal(store.size, 1);
});

test('one occurrence of a repeating event: change it, delete another, invitees shown', async () => {
  const store = new Map();
  store.set('/123/calendars/home/class.ics', {
    etag: '"x1"',
    data:
      'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:class\r\nDTSTART;TZID=Asia/Taipei:20261214T080000\r\nDTEND;TZID=Asia/Taipei:20261214T085000\r\nRRULE:FREQ=WEEKLY;BYDAY=MO\r\nSUMMARY:英文課\r\n' +
      'ORGANIZER;CN=Ms Lin:mailto:lin@school.example\r\nATTENDEE;CN=Ms Lin;PARTSTAT=ACCEPTED:mailto:lin@school.example\r\nATTENDEE;PARTSTAT=NEEDS-ACTION;ROLE=OPT-PARTICIPANT:mailto:owner@example.com\r\n' +
      'BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT10M\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n',
  });
  const cal = new Calendars(env, { fetch: fakeDav({ store }) });
  const id = 'https://p01-caldav.icloud.com/123/calendars/home/class.ics';
  let ev = await cal.listEvents({ start: '2026-12-20', end: '2027-01-12' });
  assert.deepEqual(ev.events.map((e) => e.occurrence), ['2026-12-21T08:00:00+08:00', '2026-12-28T08:00:00+08:00', '2027-01-04T08:00:00+08:00', '2027-01-11T08:00:00+08:00']);
  assert.deepEqual(ev.events[0].organizer, { name: 'Ms Lin', email: 'lin@school.example' });
  assert.deepEqual(ev.events[0].attendees, [
    { name: 'Ms Lin', email: 'lin@school.example', status: 'accepted', optional: undefined },
    { name: undefined, email: 'owner@example.com', status: 'no reply', optional: true },
  ]);

  const up = await cal.updateEvent({ id, occurrence: '2026-12-28T08:00:00+08:00', start: '2026-12-28T10:00', title: '英文課 (補課)' });
  assert.equal(up.only_occurrence, '2026-12-28T08:00:00+08:00');
  assert.equal(up.start, '2026-12-28T10:00:00+08:00');
  assert.equal(up.end, '2026-12-28T10:50:00+08:00', 'keeps the length');
  const saved = store.get('/123/calendars/home/class.ics').data;
  assert.match(saved, /RECURRENCE-ID;TZID=Asia\/Taipei:20261228T080000/);
  assert.equal((saved.match(/BEGIN:VALARM/g) || []).length, 2, 'the copy keeps its alert');

  const del = await cal.deleteObject({ id, occurrence: '2027-01-04T08:00:00+08:00' }, 'VEVENT');
  assert.equal(del.only_occurrence, '2027-01-04T08:00:00+08:00');
  assert.match(store.get('/123/calendars/home/class.ics').data, /EXDATE;TZID=Asia\/Taipei:20270104T080000/);

  ev = await cal.listEvents({ start: '2026-12-20', end: '2027-01-12' });
  assert.deepEqual(ev.events.map((e) => [e.title, e.start, e.changed_occurrence]), [
    ['英文課', '2026-12-21T08:00:00+08:00', undefined],
    ['英文課 (補課)', '2026-12-28T10:00:00+08:00', true],
    ['英文課', '2027-01-11T08:00:00+08:00', undefined],
  ]);
  // Changing the changed one again edits the same copy, found by its occurrence.
  await cal.updateEvent({ id, occurrence: '2026-12-28T08:00:00+08:00', location: '圖書館' });
  assert.equal((store.get('/123/calendars/home/class.ics').data.match(/RECURRENCE-ID/g) || []).length, 1);
  // Deleting the changed occurrence removes its copy too.
  await cal.deleteObject({ id, occurrence: '2026-12-28T08:00:00+08:00' }, 'VEVENT');
  ev = await cal.listEvents({ start: '2026-12-20', end: '2027-01-12' });
  assert.deepEqual(ev.events.map((e) => e.start), ['2026-12-21T08:00:00+08:00', '2027-01-11T08:00:00+08:00']);
  await assert.rejects(cal.updateEvent({ id, occurrence: '2026-12-22T08:00', title: 'x' }), /no occurrence starting/);
});

test('create a repeating event; daylight-saving zones keep their wall-clock time; stop repeating', async () => {
  const store = new Map();
  const cal = new Calendars(env, { fetch: fakeDav({ store }) });
  const made = await cal.createEvent({ title: '社團', start: '2027-01-04T16:00', end: '2027-01-04T17:30', repeat: { frequency: 'weekly', days: ['MO', 'TH'], count: 6 } });
  const raw = () => store.get(new URL(made.id).pathname).data;
  assert.match(raw(), /RRULE:FREQ=WEEKLY;BYDAY=MO,TH;COUNT=6/);
  assert.match(raw(), /DTSTART:20270104T080000Z/, 'Taipei has no daylight saving, so UTC is fine');
  const ev = await cal.listEvents({ start: '2027-01-01', end: '2027-02-01' });
  assert.deepEqual(ev.events.map((e) => e.start.slice(0, 16)), ['2027-01-04T16:00', '2027-01-07T16:00', '2027-01-11T16:00', '2027-01-14T16:00', '2027-01-18T16:00', '2027-01-21T16:00']);

  const ny = await cal.createEvent({ title: 'Standup', start: '2027-03-08T09:00', time_zone: 'America/New_York', repeat: { frequency: 'daily', until: '2027-03-16' } });
  const nyRaw = store.get(new URL(ny.id).pathname).data;
  assert.match(nyRaw, /DTSTART;TZID=America\/New_York:20270308T090000/);
  assert.match(nyRaw, /UNTIL=20270317T035959Z/);
  const nyEv = await cal.listEvents({ start: '2027-03-12', end: '2027-03-17', time_zone: 'America/New_York', text: 'Standup' });
  assert.ok(nyEv.events.every((e) => e.start.slice(11, 16) === '09:00'), 'stays at 9:00 across the March clock change');
  assert.equal(nyEv.events.length, 5);

  await cal.updateEvent({ id: made.id, stop_repeating: true });
  assert.doesNotMatch(raw(), /RRULE/);
  await cal.updateEvent({ id: made.id, repeat: { frequency: 'monthly', interval: 2 } });
  assert.match(raw(), /RRULE:FREQ=MONTHLY;INTERVAL=2/);
  await assert.rejects(cal.createEvent({ title: 'x', start: '2027-01-04', repeat: { frequency: 'daily', days: ['MO'] } }), /weekly repeats only/);
  await assert.rejects(cal.updateEvent({ id: made.id, occurrence: '2027-01-04T16:00', repeat: { frequency: 'daily' } }), /whole series/);
});
