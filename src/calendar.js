// Calendars and reminders over iCloud CalDAV.
import { Dav } from './dav.js';
import { textOf, findAll } from './xml.js';
import {
  durationMs, escapeText, exdatesOf, formatInZone, icsDate, icsUtc, occurrences, param, parseIcs, prop, props, stampLike,
  randomUid, readInput, readTime, serialize, setProp, unescapeText, validZone, zonedToUtc, zoneOffset,
} from './ical.js';

const ACTS = 'This changes the real iCloud account: it shows up on every device signed in to it.';

const repeatSchema = {
  type: 'object',
  description: 'Make it repeat.',
  properties: {
    frequency: { type: 'string', enum: ['daily', 'weekly', 'monthly', 'yearly'] },
    interval: { type: 'integer', minimum: 1, maximum: 365, description: 'Every this many days, weeks, months or years. Default 1.' },
    days: { type: 'array', items: { type: 'string', enum: ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] }, description: 'For weekly: which weekdays. Default the start day.' },
    count: { type: 'integer', minimum: 1, maximum: 1000, description: 'Stop after this many times.' },
    until: { type: 'string', description: 'Stop after this date, YYYY-MM-DD.' },
  },
  required: ['frequency'],
  additionalProperties: false,
};

export const CALENDAR_TOOLS = [
  {
    name: 'list_calendars',
    title: 'List calendars and reminder lists',
    description: 'List the iCloud calendars and, where iCloud shares them, reminder lists, with what each holds (events, reminders or both).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'list_events',
    title: 'List events',
    description:
      'List calendar events between two times, soonest first, with repeating events expanded into their dates (each with an occurrence value for changing just that one) and who is invited. Defaults to the next 7 days across all calendars. Times are shown in the server\'s time zone unless you pass time_zone.',
    inputSchema: {
      type: 'object',
      properties: {
        start: { type: 'string', description: 'From this time, like 2026-12-20 or 2026-12-20T09:00. Default now.' },
        end: { type: 'string', description: 'Up to this time. Default 7 days after start.' },
        calendar: { type: 'string', description: 'Only this calendar (name or id from list_calendars).' },
        text: { type: 'string', description: 'Only events whose title, place or notes contain this.' },
        time_zone: { type: 'string', description: 'IANA time zone for input and output, like Asia/Taipei.' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Most events to return (default 50).' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'create_event',
    title: 'Create an event',
    description: `Add an event to an iCloud calendar, once or repeating. ${ACTS}`,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        start: { type: 'string', description: '2026-12-20T14:30 (in time_zone), or 2026-12-20 for an all-day event.' },
        end: { type: 'string', description: 'End time, or for all-day events the last day. Default 1 hour after start (all-day: same day).' },
        calendar: { type: 'string', description: 'Calendar name or id. Default: the first calendar that holds events.' },
        location: { type: 'string' },
        notes: { type: 'string' },
        url: { type: 'string' },
        alert_minutes_before: { type: 'integer', minimum: 0, maximum: 40320, description: 'Add an alert this many minutes before.' },
        repeat: repeatSchema,
        time_zone: { type: 'string', description: 'IANA time zone the times are in. Default: the server\'s.' },
      },
      required: ['title', 'start'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'update_event',
    title: 'Change an event',
    description: `Change an event's title, times, place, notes or link. For a repeating event this changes every occurrence, unless you pass occurrence to change just that one. ${ACTS}`,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The event id from list_events.' },
        title: { type: 'string' },
        start: { type: 'string' },
        end: { type: 'string' },
        location: { type: 'string', description: 'Empty string removes it.' },
        notes: { type: 'string', description: 'Empty string removes them.' },
        url: { type: 'string', description: 'Empty string removes it.' },
        occurrence: { type: 'string', description: 'For a repeating event: the occurrence value from list_events, to change only that one.' },
        repeat: { ...repeatSchema, description: 'Change how the whole series repeats, or make a single event repeat.' },
        stop_repeating: { type: 'boolean', description: 'Turn a repeating event into a single event at its first date.' },
        time_zone: { type: 'string' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'delete_event',
    title: 'Delete an event',
    description: `Delete an event. For a repeating event this deletes every occurrence, unless you pass occurrence to delete just that one. It cannot be brought back. ${ACTS}`,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The event id from list_events.' },
        occurrence: { type: 'string', description: 'For a repeating event: the occurrence value from list_events, to delete only that one.' },
        time_zone: { type: 'string' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'list_reminders',
    title: 'List reminders',
    description:
      'List reminders from the reminder lists iCloud shares over CalDAV. Reminders made in the newer Reminders app (iOS 13 and later) are not shared this way by Apple, so they may be missing.',
    inputSchema: {
      type: 'object',
      properties: {
        list: { type: 'string', description: 'Only this list (name or id).' },
        include_completed: { type: 'boolean', description: 'Also show completed reminders (default false).' },
        time_zone: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'create_reminder',
    title: 'Create a reminder',
    description: `Add a reminder to a CalDAV reminder list. ${ACTS}`,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        list: { type: 'string', description: 'Reminder list name or id. Default: the first one.' },
        due: { type: 'string', description: '2026-12-20T09:00 or 2026-12-20.' },
        notes: { type: 'string' },
        priority: { type: 'string', enum: ['none', 'low', 'medium', 'high'] },
        time_zone: { type: 'string' },
      },
      required: ['title'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'update_reminder',
    title: 'Change or complete a reminder',
    description: `Change a reminder, or mark it done or not done. ${ACTS}`,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The reminder id from list_reminders.' },
        title: { type: 'string' },
        due: { type: 'string', description: 'Empty string removes the due date.' },
        notes: { type: 'string' },
        completed: { type: 'boolean' },
        priority: { type: 'string', enum: ['none', 'low', 'medium', 'high'] },
        time_zone: { type: 'string' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'delete_reminder',
    title: 'Delete a reminder',
    description: `Delete a reminder. It cannot be brought back. ${ACTS}`,
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  },
];

const PRIORITY = { none: '0', high: '1', medium: '5', low: '9' };
const priorityName = (v) => {
  const n = +v || 0;
  if (!n) return undefined;
  return n <= 4 ? 'high' : n === 5 ? 'medium' : 'low';
};

// {frequency, interval, days, count, until} -> an RRULE value.
export function buildRrule(rep, tz, allDay) {
  const freq = String(rep.frequency || '').toUpperCase();
  if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(freq)) throw new Error('repeat.frequency must be daily, weekly, monthly or yearly');
  const parts = [`FREQ=${freq}`];
  const interval = Number(rep.interval || 1);
  if (!Number.isInteger(interval) || interval < 1 || interval > 365) throw new Error('repeat.interval must be a whole number from 1 to 365');
  if (interval > 1) parts.push(`INTERVAL=${interval}`);
  if (rep.days?.length) {
    if (freq !== 'WEEKLY') throw new Error('repeat.days works with weekly repeats only');
    const days = [...new Set(rep.days.map((d) => String(d).toUpperCase()))];
    if (days.some((d) => !['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'].includes(d))) throw new Error('repeat.days are MO, TU, WE, TH, FR, SA, SU');
    parts.push(`BYDAY=${days.join(',')}`);
  }
  if (rep.count != null && rep.until) throw new Error('Give repeat.count or repeat.until, not both');
  if (rep.count != null) {
    if (!Number.isInteger(rep.count) || rep.count < 1 || rep.count > 1000) throw new Error('repeat.count must be from 1 to 1000');
    parts.push(`COUNT=${rep.count}`);
  }
  if (rep.until) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(rep.until).trim());
    if (!m) throw new Error('repeat.until must look like 2027-06-30');
    parts.push(`UNTIL=${allDay ? icsDate(+m[1], +m[2], +m[3]) : icsUtc(zonedToUtc(+m[1], +m[2], +m[3], 23, 59, 59, tz))}`);
  }
  return parts.join(';');
}

// A zone whose clocks never change in the coming year can hold a repeating event in UTC;
// one with daylight saving needs the zone named, so the time stays put on the wall clock.
function steadyZone(tz, ms) {
  const first = zoneOffset(tz, ms);
  for (let i = 1; i <= 12; i++) if (zoneOffset(tz, ms + i * 30 * 86400000) !== first) return false;
  return true;
}

// Who is invited and who organised it, read-only (this server never sends invitations).
function people(ev) {
  const who = (p) => {
    const email = String(p.value || '').replace(/^mailto:/i, '').trim() || undefined;
    const name = param(p, 'CN') || undefined;
    return { name: name && name !== email ? name : undefined, email };
  };
  const org = prop(ev, 'ORGANIZER');
  const att = props(ev, 'ATTENDEE').slice(0, 50).map((p) => ({
    ...who(p),
    status: (param(p, 'PARTSTAT') || '').toLowerCase().replace('needs-action', 'no reply') || undefined,
    optional: param(p, 'ROLE') === 'OPT-PARTICIPANT' || undefined,
  }));
  return { organizer: org ? who(org) : undefined, attendees: att.length ? att : undefined };
}

export class Calendars {
  constructor(env, deps) {
    this.env = env;
    this.dav = new Dav({
      base: env.CALDAV_URL || 'https://caldav.icloud.com',
      user: env.ICLOUD_USERNAME,
      pass: env.ICLOUD_APP_PASSWORD,
      fetchImpl: deps.fetch,
      kv: env.STATE,
      kind: 'caldav',
    });
  }

  zone(args) {
    const tz = args?.time_zone || this.env.DEFAULT_TIMEZONE || 'UTC';
    if (!validZone(tz)) throw new Error(`Unknown time zone "${tz}". Use an IANA name like Asia/Taipei.`);
    return tz;
  }

  async calendars() {
    if (this._cals) return this._cals;
    const home = await this.dav.home();
    const r = await this.dav.propfind(home, '<d:displayname/><d:resourcetype/><c:supported-calendar-component-set/><ic:calendar-color/><d:current-user-privilege-set/>', 1);
    this._cals = r.items
      .filter((i) => i.props.resourcetype && findAll(i.props.resourcetype, 'calendar').length)
      .map((i) => {
        const comps = findAll(i.props['supported-calendar-component-set'], 'comp').map((c) => c.attrs.name);
        const privs = findAll(i.props['current-user-privilege-set'], 'privilege').map((p) => p.children[0]?.name);
        return {
          id: this.dav.abs(i.href, r.url),
          name: textOf(i.props.displayname) || i.href.split('/').filter(Boolean).pop(),
          events: !comps.length || comps.includes('VEVENT'),
          reminders: comps.includes('VTODO'),
          read_only: privs.length ? !privs.some((p) => p === 'write' || p === 'all' || p === 'write-content') : undefined,
          color: textOf(i.props['calendar-color']) || undefined,
        };
      });
    return this._cals;
  }

  async pick(nameOrId, kind) {
    const cals = (await this.calendars()).filter((c) => c[kind]);
    if (!cals.length) {
      throw new Error(
        kind === 'reminders'
          ? 'iCloud shares no reminder lists over CalDAV for this account. Apple does not share lists from the newer Reminders app (iOS 13 and later) this way.'
          : 'This account has no calendars that hold events.',
      );
    }
    if (!nameOrId) return cals.find((c) => !c.read_only) || cals[0];
    const want = String(nameOrId).toLowerCase();
    const hit = cals.find((c) => c.id === nameOrId) || cals.find((c) => c.name.toLowerCase() === want);
    if (!hit) throw new Error(`No ${kind === 'reminders' ? 'reminder list' : 'calendar'} called "${nameOrId}". Choices: ${cals.map((c) => c.name).join(', ')}`);
    return hit;
  }

  async listCalendars() {
    const cals = await this.calendars();
    return { calendars: cals, time_zone: this.zone({}) };
  }

  async listEvents(args = {}) {
    const tz = this.zone(args);
    const from = args.start ? readInput(args.start, tz) : { ms: Date.now() };
    const fromMs = from.allDay ? readInput(`${args.start}T00:00`, tz).ms : from.ms;
    let toMs;
    if (args.end) {
      const e = readInput(args.end, tz);
      toMs = e.allDay ? readInput(`${args.end}T00:00`, tz).ms + 86400000 : e.ms;
    } else toMs = fromMs + 7 * 86400000;
    if (toMs <= fromMs) throw new Error('end must be after start');
    if (toMs - fromMs > 366 * 86400000) throw new Error('Ask for at most one year at a time');
    const cals = args.calendar ? [await this.pick(args.calendar, 'events')] : (await this.calendars()).filter((c) => c.events);
    const body = `<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${icsUtc(fromMs)}" end="${icsUtc(toMs)}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`;
    const out = [];
    const errors = [];
    await Promise.all(
      cals.map(async (cal) => {
        try {
          const r = await this.dav.report(cal.id, body, 1);
          for (const item of r.items) {
            const data = textOf(item.props['calendar-data']);
            if (!data) continue;
            out.push(...this.eventsFrom(data, this.dav.abs(item.href, r.url), cal, fromMs, toMs, tz));
          }
        } catch (e) {
          errors.push(`${cal.name}: ${e.message}`);
        }
      }),
    );
    const want = args.text ? String(args.text).toLowerCase() : null;
    const list = out
      .filter((e) => !want || [e.title, e.location, e.notes].some((x) => x && x.toLowerCase().includes(want)))
      .sort((a, b) => a._ms - b._ms);
    const limit = Math.min(200, Math.max(1, +args.limit || 50));
    return {
      time_zone: tz,
      from: formatInZone(fromMs, tz),
      to: formatInZone(toMs, tz),
      total: list.length,
      events: list.slice(0, limit).map(({ _ms, ...e }) => e),
      errors: errors.length ? errors : undefined,
    };
  }

  eventsFrom(data, href, cal, fromMs, toMs, tz) {
    const ics = parseIcs(data);
    const vcal = ics.children.find((c) => c.name === 'VCALENDAR') || ics;
    const events = vcal.children.filter((c) => c.name === 'VEVENT');
    const overrides = new Map();
    for (const ev of events) {
      const rid = prop(ev, 'RECURRENCE-ID');
      if (rid) overrides.set(readTime(rid, tz)?.ms, ev);
    }
    const out = [];
    for (const ev of events) {
      const start = readTime(prop(ev, 'DTSTART'), tz);
      if (!start) continue;
      const endProp = readTime(prop(ev, 'DTEND'), tz);
      const dur = endProp ? endProp.ms - start.ms : prop(ev, 'DURATION') ? durationMs(prop(ev, 'DURATION').value) : start.allDay ? 86400000 : 0;
      const isOverride = !!prop(ev, 'RECURRENCE-ID');
      const rrule = prop(ev, 'RRULE');
      let starts;
      if (rrule && !isOverride) {
        starts = occurrences(start, rrule.value, exdatesOf(ev, tz), fromMs - Math.max(dur, 0), toMs, tz).filter((ms) => !overrides.has(ms));
      } else {
        starts = start.ms < toMs && start.ms + Math.max(dur, 1) > fromMs ? [start.ms] : [];
      }
      for (const ms of starts) {
        if (ms + Math.max(dur, 1) <= fromMs) continue;
        const e = this.describe(ev, href, cal, ms, dur, start.allDay, !!rrule || isOverride, tz);
        if (rrule || isOverride) {
          const occ = isOverride ? readTime(prop(ev, 'RECURRENCE-ID'), tz) : { ms, allDay: start.allDay };
          if (occ) e.occurrence = occ.allDay ? new Date(occ.ms).toISOString().slice(0, 10) : formatInZone(occ.ms, tz);
          if (isOverride) e.changed_occurrence = true;
        }
        out.push(e);
      }
    }
    return out;
  }

  describe(ev, href, cal, ms, dur, allDay, repeats, tz) {
    const txt = (n) => (prop(ev, n) ? unescapeText(prop(ev, n).value) : undefined);
    const day = (t) => new Date(t).toISOString().slice(0, 10);
    const notes = txt('DESCRIPTION');
    return {
      _ms: ms,
      id: href,
      calendar: cal.name,
      title: txt('SUMMARY') || '(no title)',
      start: allDay ? day(ms) : formatInZone(ms, tz),
      end: allDay ? day(ms + dur - 86400000 >= ms ? ms + dur - 86400000 : ms) : formatInZone(ms + dur, tz),
      all_day: allDay || undefined,
      location: txt('LOCATION'),
      notes: notes && notes.length > 2000 ? notes.slice(0, 2000) + '…' : notes,
      url: prop(ev, 'URL')?.value,
      repeats: repeats || undefined,
      status: prop(ev, 'STATUS')?.value?.toLowerCase(),
      ...people(ev),
    };
  }

  // Finds one occurrence of a repeating event by the start list_events gave for it.
  occurrenceAt(ics, value, tz) {
    const vcal = ics.children.find((c) => c.name === 'VCALENDAR') || ics;
    const master = this.master(ics, 'VEVENT');
    const start = readTime(prop(master, 'DTSTART'), tz);
    const rrule = prop(master, 'RRULE');
    if (!rrule || !start) throw new Error('That event does not repeat; leave out occurrence');
    const want = readInput(value, tz);
    const ms = want.allDay ? Date.UTC(want.y, want.mo - 1, want.d) : want.ms;
    const override = vcal.children.find((c) => c.name === 'VEVENT' && prop(c, 'RECURRENCE-ID') && readTime(prop(c, 'RECURRENCE-ID'), tz)?.ms === ms);
    const real = override || occurrences(start, rrule.value, exdatesOf(master, tz), ms - 1, ms + 1, tz).includes(ms);
    if (!real) throw new Error(`The event has no occurrence starting at ${value}. Use the occurrence value from list_events.`);
    return { vcal, master, start, ms, override };
  }

  async getObject(id) {
    const href = this.dav.abs(String(id).split('#')[0]);
    if (!/\.ics$/i.test(href)) throw new Error('That id is not an event or reminder id from this server');
    await this.dav.home();
    if (!href.startsWith(this.dav._home)) throw new Error('That id does not belong to this account\'s calendars');
    const r = await this.dav.request('GET', href, { ok: [200] });
    return { href, etag: r.etag, text: r.text, ics: parseIcs(r.text) };
  }

  async put(href, ics, etag, create, original) {
    const headers = { 'content-type': 'text/calendar; charset=utf-8' };
    if (create) {
      await this.dav.request('PUT', href, { body: serialize(ics), headers: { ...headers, 'if-none-match': '*' }, ok: [200, 201, 204] });
      return;
    }
    await this.dav.conditional('PUT', href, { body: serialize(ics), headers, etag, original });
  }

  setTimes(ev, args, tz, { isNew }) {
    if (args.start === undefined && args.end === undefined) return;
    const oldStart = readTime(prop(ev, 'DTSTART'), tz);
    const oldEnd = readTime(prop(ev, 'DTEND'), tz);
    const start = args.start !== undefined ? readInput(args.start, tz) : oldStart;
    let end;
    if (args.end !== undefined && args.end !== '') {
      end = readInput(args.end, tz);
      if (start.allDay !== end.allDay) throw new Error('start and end must both be dates or both be times');
      if (start.allDay) end = { ...end, ms: end.ms + 86400000 };
    } else if (!isNew && oldStart && oldEnd && args.start !== undefined) {
      end = { allDay: start.allDay, ms: start.ms + (oldEnd.ms - oldStart.ms) };
    } else if (!isNew && oldEnd) {
      end = oldEnd;
    } else {
      end = { allDay: start.allDay, ms: start.ms + (start.allDay ? 86400000 : 3600000) };
    }
    if (end.ms <= start.ms) throw new Error('end must be after start');
    ev.props = ev.props.filter((p) => p.name !== 'DURATION');
    const d = (t) => new Date(t.ms);
    if (start.allDay) {
      setProp(ev, 'DTSTART', icsDate(d(start).getUTCFullYear(), d(start).getUTCMonth() + 1, d(start).getUTCDate()), ';VALUE=DATE');
      setProp(ev, 'DTEND', icsDate(d(end).getUTCFullYear(), d(end).getUTCMonth() + 1, d(end).getUTCDate()), ';VALUE=DATE');
    } else {
      setProp(ev, 'DTSTART', icsUtc(start.ms));
      setProp(ev, 'DTEND', icsUtc(end.ms));
    }
  }

  setText(comp, name, value) {
    if (value === undefined) return;
    setProp(comp, name, value === '' ? null : escapeText(value));
  }

  touch(comp, isNew) {
    const now = icsUtc(Date.now());
    setProp(comp, 'DTSTAMP', now);
    setProp(comp, 'LAST-MODIFIED', now);
    if (isNew) setProp(comp, 'CREATED', now);
    else setProp(comp, 'SEQUENCE', String((+(prop(comp, 'SEQUENCE')?.value) || 0) + 1));
  }

  async createEvent(args) {
    const tz = this.zone(args);
    const cal = await this.pick(args.calendar, 'events');
    if (cal.read_only) throw new Error(`The calendar "${cal.name}" is read-only`);
    const uid = randomUid();
    const ev = { name: 'VEVENT', props: [{ name: 'UID', params: '', value: uid }], children: [] };
    this.touch(ev, true);
    this.setText(ev, 'SUMMARY', args.title);
    this.setTimes(ev, args, tz, { isNew: true });
    this.setText(ev, 'LOCATION', args.location);
    this.setText(ev, 'DESCRIPTION', args.notes);
    if (args.url) setProp(ev, 'URL', String(args.url));
    if (args.repeat) this.setRepeat(ev, args.repeat, tz);
    if (Number.isInteger(args.alert_minutes_before)) {
      ev.children.push({
        name: 'VALARM',
        props: [
          { name: 'ACTION', params: '', value: 'DISPLAY' },
          { name: 'DESCRIPTION', params: '', value: escapeText(args.title) },
          { name: 'TRIGGER', params: '', value: `-PT${args.alert_minutes_before}M` },
        ],
        children: [],
      });
    }
    const ics = { name: 'ROOT', props: [], children: [{ name: 'VCALENDAR', props: [{ name: 'VERSION', params: '', value: '2.0' }, { name: 'PRODID', params: '', value: '-//icloud-mcp//EN' }], children: [ev] }] };
    const href = new URL(`${encodeURIComponent(uid)}.ics`, cal.id.endsWith('/') ? cal.id : cal.id + '/').toString();
    await this.put(href, ics, null, true);
    return { created: true, id: href, calendar: cal.name, ...this.summary(ev, tz) };
  }

  setRepeat(ev, rep, tz) {
    const start = readTime(prop(ev, 'DTSTART'), tz);
    setProp(ev, 'RRULE', buildRrule(rep, tz, start.allDay));
    if (!start.allDay && /Z$/.test(prop(ev, 'DTSTART').value) && tz !== 'UTC' && !steadyZone(tz, start.ms)) {
      // Write the times in the event's own zone so a weekly 9:00 stays 9:00 across daylight saving.
      const end = readTime(prop(ev, 'DTEND'), tz);
      const local = (ms) => stampLike({ value: '20000101T000000', params: `;TZID=${tz}` }, ms, tz);
      const s = local(start.ms);
      setProp(ev, 'DTSTART', s.value, s.params);
      if (end) {
        const e = local(end.ms);
        setProp(ev, 'DTEND', e.value, e.params);
      }
    }
  }

  summary(comp, tz) {
    const s = readTime(prop(comp, 'DTSTART') || prop(comp, 'DUE'), tz);
    const e = readTime(prop(comp, 'DTEND'), tz);
    const fmt = (t, isEnd) => (!t ? undefined : t.allDay ? new Date(t.ms - (isEnd ? 86400000 : 0)).toISOString().slice(0, 10) : formatInZone(t.ms, tz));
    return { title: unescapeText(prop(comp, 'SUMMARY')?.value || ''), start: fmt(s), end: fmt(e, true) };
  }

  master(ics, kind) {
    const vcal = ics.children.find((c) => c.name === 'VCALENDAR') || ics;
    const list = vcal.children.filter((c) => c.name === kind);
    const m = list.find((c) => !prop(c, 'RECURRENCE-ID')) || list[0];
    if (!m) throw new Error(kind === 'VEVENT' ? 'That id is not an event' : 'That id is not a reminder');
    return m;
  }

  async updateEvent(args) {
    const tz = this.zone(args);
    const { href, etag, ics, text } = await this.getObject(args.id);
    let ev = this.master(ics, 'VEVENT');
    let single;
    if (args.occurrence) {
      // Change one occurrence: store it as its own copy, marked with the time it replaces.
      const o = this.occurrenceAt(ics, args.occurrence, tz);
      single = o.ms;
      if (o.override) ev = o.override;
      else {
        const masterEnd = readTime(prop(o.master, 'DTEND'), tz);
        const dur = masterEnd ? masterEnd.ms - o.start.ms : prop(o.master, 'DURATION') ? durationMs(prop(o.master, 'DURATION').value) : o.start.allDay ? 86400000 : 3600000;
        const skip = new Set(['RRULE', 'RDATE', 'EXDATE', 'EXRULE', 'DTSTART', 'DTEND', 'DURATION', 'RECURRENCE-ID']);
        ev = {
          name: 'VEVENT',
          props: o.master.props.filter((p) => !skip.has(p.name)).map((p) => ({ ...p })),
          children: o.master.children.map((c) => structuredClone(c)),
        };
        const rid = stampLike(prop(o.master, 'DTSTART'), o.ms, tz);
        ev.props.push({ name: 'RECURRENCE-ID', params: rid.params, value: rid.value });
        const day = (t) => { const d = new Date(t); return icsDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()); };
        if (o.start.allDay) {
          ev.props.push({ name: 'DTSTART', params: ';VALUE=DATE', value: day(o.ms) }, { name: 'DTEND', params: ';VALUE=DATE', value: day(o.ms + Math.max(dur, 86400000)) });
        } else {
          ev.props.push({ name: 'DTSTART', params: '', value: icsUtc(o.ms) }, { name: 'DTEND', params: '', value: icsUtc(o.ms + dur) });
        }
        o.vcal.children.push(ev);
      }
    }
    this.setText(ev, 'SUMMARY', args.title);
    this.setTimes(ev, args, tz, { isNew: false });
    this.setText(ev, 'LOCATION', args.location);
    this.setText(ev, 'DESCRIPTION', args.notes);
    if (args.url !== undefined) setProp(ev, 'URL', args.url === '' ? null : String(args.url));
    if ((args.repeat || args.stop_repeating) && single !== undefined) throw new Error('repeat and stop_repeating change the whole series; leave out occurrence');
    if (args.repeat && args.stop_repeating) throw new Error('Give repeat or stop_repeating, not both');
    if (args.repeat) this.setRepeat(ev, args.repeat, tz);
    if (args.stop_repeating) {
      ev.props = ev.props.filter((p) => !['RRULE', 'RDATE', 'EXDATE', 'EXRULE'].includes(p.name));
      const vcal = ics.children.find((c) => c.name === 'VCALENDAR') || ics;
      vcal.children = vcal.children.filter((c) => !(c.name === 'VEVENT' && prop(c, 'RECURRENCE-ID')));
    }
    this.touch(ev, false);
    await this.put(href, ics, etag, false, text);
    return {
      updated: true,
      id: href,
      repeats: !!prop(ev, 'RRULE') || undefined,
      only_occurrence: single !== undefined ? args.occurrence : undefined,
      ...this.summary(ev, tz),
    };
  }

  // Delete one occurrence of a repeating event; the rest stay.
  async deleteOccurrence(args) {
    const tz = this.zone(args);
    const { href, etag, ics, text } = await this.getObject(args.id);
    const o = this.occurrenceAt(ics, args.occurrence, tz);
    if (o.override) o.vcal.children = o.vcal.children.filter((c) => c !== o.override);
    const ex = stampLike(prop(o.master, 'DTSTART'), o.ms, tz);
    o.master.props.push({ name: 'EXDATE', params: ex.params, value: ex.value });
    this.touch(o.master, false);
    await this.put(href, ics, etag, false, text);
    return { deleted: true, id: href, only_occurrence: args.occurrence, title: unescapeText(prop(o.master, 'SUMMARY')?.value || '') };
  }

  async deleteObject(args, kind) {
    if (kind === 'VEVENT' && args.occurrence) return this.deleteOccurrence(args);
    const { href, etag, ics, text } = await this.getObject(args.id);
    const comp = this.master(ics, kind);
    await this.dav.conditional('DELETE', href, { etag, original: text });
    return { deleted: true, id: href, title: unescapeText(prop(comp, 'SUMMARY')?.value || '') };
  }

  async listReminders(args = {}) {
    const tz = this.zone(args);
    const lists = args.list ? [await this.pick(args.list, 'reminders')] : (await this.calendars()).filter((c) => c.reminders);
    if (!lists.length) await this.pick(null, 'reminders'); // throws the explanation
    const filter = '<c:comp-filter name="VTODO"/>';
    const body = `<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR">${filter}</c:comp-filter></c:filter></c:calendar-query>`;
    const out = [];
    const errors = [];
    await Promise.all(
      lists.map(async (list) => {
        try {
          const r = await this.dav.report(list.id, body, 1);
          for (const item of r.items) {
            const data = textOf(item.props['calendar-data']);
            if (!data) continue;
            const ics = parseIcs(data);
            const vcal = ics.children.find((c) => c.name === 'VCALENDAR') || ics;
            for (const t of vcal.children.filter((c) => c.name === 'VTODO')) {
              const done = prop(t, 'STATUS')?.value === 'COMPLETED' || !!prop(t, 'COMPLETED');
              if (done && !args.include_completed) continue;
              const due = readTime(prop(t, 'DUE'), tz);
              out.push({
                id: this.dav.abs(item.href, r.url),
                list: list.name,
                title: unescapeText(prop(t, 'SUMMARY')?.value || '(no title)'),
                due: due ? (due.allDay ? new Date(due.ms).toISOString().slice(0, 10) : formatInZone(due.ms, tz)) : undefined,
                completed: done || undefined,
                priority: priorityName(prop(t, 'PRIORITY')?.value),
                notes: prop(t, 'DESCRIPTION') ? unescapeText(prop(t, 'DESCRIPTION').value).slice(0, 2000) : undefined,
                _due: due ? due.ms : Infinity,
              });
            }
          }
        } catch (e) {
          errors.push(`${list.name}: ${e.message}`);
        }
      }),
    );
    out.sort((a, b) => a._due - b._due);
    const limit = Math.min(200, Math.max(1, +args.limit || 100));
    return { time_zone: tz, total: out.length, reminders: out.slice(0, limit).map(({ _due, ...r }) => r), errors: errors.length ? errors : undefined };
  }

  setDue(t, due, tz) {
    if (due === undefined) return;
    if (due === '') return setProp(t, 'DUE', null);
    const d = readInput(due, tz);
    const day = new Date(d.ms);
    if (d.allDay) setProp(t, 'DUE', icsDate(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate()), ';VALUE=DATE');
    else setProp(t, 'DUE', icsUtc(d.ms));
  }

  async createReminder(args) {
    const tz = this.zone(args);
    const list = await this.pick(args.list, 'reminders');
    const uid = randomUid();
    const t = { name: 'VTODO', props: [{ name: 'UID', params: '', value: uid }, { name: 'STATUS', params: '', value: 'NEEDS-ACTION' }], children: [] };
    this.touch(t, true);
    this.setText(t, 'SUMMARY', args.title);
    this.setText(t, 'DESCRIPTION', args.notes);
    this.setDue(t, args.due, tz);
    if (args.priority) setProp(t, 'PRIORITY', PRIORITY[args.priority] || '0');
    const ics = { name: 'ROOT', props: [], children: [{ name: 'VCALENDAR', props: [{ name: 'VERSION', params: '', value: '2.0' }, { name: 'PRODID', params: '', value: '-//icloud-mcp//EN' }], children: [t] }] };
    const href = new URL(`${encodeURIComponent(uid)}.ics`, list.id.endsWith('/') ? list.id : list.id + '/').toString();
    await this.put(href, ics, null, true);
    return { created: true, id: href, list: list.name, title: args.title };
  }

  async updateReminder(args) {
    const tz = this.zone(args);
    const { href, etag, ics, text } = await this.getObject(args.id);
    const t = this.master(ics, 'VTODO');
    this.setText(t, 'SUMMARY', args.title);
    this.setText(t, 'DESCRIPTION', args.notes);
    this.setDue(t, args.due, tz);
    if (args.priority) setProp(t, 'PRIORITY', PRIORITY[args.priority] || '0');
    if (args.completed === true) {
      setProp(t, 'STATUS', 'COMPLETED');
      setProp(t, 'COMPLETED', icsUtc(Date.now()));
      setProp(t, 'PERCENT-COMPLETE', '100');
    } else if (args.completed === false) {
      setProp(t, 'STATUS', 'NEEDS-ACTION');
      setProp(t, 'COMPLETED', null);
      setProp(t, 'PERCENT-COMPLETE', null);
    }
    this.touch(t, false);
    await this.put(href, ics, etag, false, text);
    return { updated: true, id: href, title: unescapeText(prop(t, 'SUMMARY')?.value || ''), completed: prop(t, 'STATUS')?.value === 'COMPLETED' };
  }
}

export async function callCalendarTool(cal, name, args) {
  switch (name) {
    case 'list_calendars':
      return cal.listCalendars(args);
    case 'list_events':
      return cal.listEvents(args);
    case 'create_event':
      return cal.createEvent(args);
    case 'update_event':
      return cal.updateEvent(args);
    case 'delete_event':
      return cal.deleteObject(args, 'VEVENT');
    case 'list_reminders':
      return cal.listReminders(args);
    case 'create_reminder':
      return cal.createReminder(args);
    case 'update_reminder':
      return cal.updateReminder(args);
    case 'delete_reminder':
      return cal.deleteObject(args, 'VTODO');
    default:
      return undefined;
  }
}

