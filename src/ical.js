// iCalendar (RFC 5545) reading and writing for events and reminders, plus the
// time-zone arithmetic they need (via Intl, so no zone database is bundled).
import { te } from './util.js';

// ---------- lines and components ----------

export function unfold(text) {
  return String(text).replace(/\r?\n[ \t]/g, '');
}

export function parseIcs(text) {
  const root = { name: 'ROOT', props: [], children: [] };
  const stack = [root];
  for (const line of unfold(text).split(/\r?\n/)) {
    if (!line) continue;
    const m = /^([A-Za-z0-9-]+)((?:;[^:]*)?):(.*)$/.exec(line);
    if (!m) continue;
    const name = m[1].toUpperCase();
    if (name === 'BEGIN') {
      const comp = { name: m[3].trim().toUpperCase(), props: [], children: [] };
      stack[stack.length - 1].children.push(comp);
      stack.push(comp);
    } else if (name === 'END') {
      if (stack.length > 1) stack.pop();
    } else {
      stack[stack.length - 1].props.push({ name, params: m[2] || '', value: m[3] });
    }
  }
  return root;
}

export function param(prop, key) {
  const m = new RegExp(`;${key}=("[^"]*"|[^;:]*)`, 'i').exec(prop?.params || '');
  return m ? m[1].replace(/^"|"$/g, '') : null;
}

export function prop(comp, name) {
  return comp.props.find((p) => p.name === name) || null;
}

export function props(comp, name) {
  return comp.props.filter((p) => p.name === name);
}

export function setProp(comp, name, value, params = '') {
  comp.props = comp.props.filter((p) => p.name !== name);
  if (value !== null && value !== undefined) comp.props.push({ name, params, value });
}

export function unescapeText(v) {
  return String(v || '').replace(/\\([\\;,nN])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));
}

export function escapeText(v) {
  return String(v ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

// Lines are folded at 75 octets without splitting a UTF-8 character.
export function foldLine(line) {
  if (te.encode(line).length <= 75) return line;
  const out = [];
  let cur = '';
  let curLen = 0;
  for (const ch of line) {
    const n = te.encode(ch).length;
    if (curLen + n > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = '';
      curLen = 0;
    }
    cur += ch;
    curLen += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

export function serialize(comp) {
  const lines = [];
  const walk = (c) => {
    lines.push(`BEGIN:${c.name}`);
    for (const p of c.props) lines.push(foldLine(`${p.name}${p.params}:${p.value}`));
    for (const k of c.children) walk(k);
    lines.push(`END:${c.name}`);
  };
  for (const c of comp.name === 'ROOT' ? comp.children : [comp]) walk(c);
  return lines.join('\r\n') + '\r\n';
}

// ---------- time zones ----------

const dtfCache = new Map();
function dtf(tz) {
  if (!dtfCache.has(tz)) {
    dtfCache.set(
      tz,
      new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    );
  }
  return dtfCache.get(tz);
}

export function validZone(tz) {
  try {
    dtf(tz);
    return true;
  } catch {
    return false;
  }
}

// Minutes east of UTC for a zone at a moment.
export function zoneOffset(tz, utcMs) {
  if (!tz || tz === 'UTC') return 0;
  const parts = Object.fromEntries(dtf(tz).formatToParts(new Date(utcMs)).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
  return Math.round((asUtc - Math.floor(utcMs / 1000) * 1000) / 60000);
}

// Wall-clock fields in a zone -> UTC ms.
export function zonedToUtc(y, mo, d, h, mi, s, tz) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  let off = zoneOffset(tz, guess);
  let utc = guess - off * 60000;
  const off2 = zoneOffset(tz, utc);
  if (off2 !== off) utc = guess - off2 * 60000;
  return utc;
}

const pad = (n, w = 2) => String(n).padStart(w, '0');

// UTC ms -> "2026-12-20T10:00:00+08:00" in a zone.
export function formatInZone(utcMs, tz) {
  const off = zoneOffset(tz, utcMs);
  const t = new Date(utcMs + off * 60000);
  const sign = off >= 0 ? '+' : '-';
  const a = Math.abs(off);
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}T${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:${pad(t.getUTCSeconds())}${off === 0 && tz === 'UTC' ? 'Z' : `${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`}`;
}

export function icsUtc(ms) {
  const t = new Date(ms);
  return `${t.getUTCFullYear()}${pad(t.getUTCMonth() + 1)}${pad(t.getUTCDate())}T${pad(t.getUTCHours())}${pad(t.getUTCMinutes())}${pad(t.getUTCSeconds())}Z`;
}

export function icsDate(y, m, d) {
  return `${y}${pad(m)}${pad(d)}`;
}

// A time written the way an existing DTSTART is written (UTC, a TZID zone, floating or a date),
// as RECURRENCE-ID and EXDATE must match it.
export function stampLike(dtstart, ms, fallbackTz = 'UTC') {
  const v = dtstart.value.trim();
  if (/^\d{8}$/.test(v) || param(dtstart, 'VALUE') === 'DATE') {
    const t = new Date(ms);
    return { value: icsDate(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()), params: ';VALUE=DATE' };
  }
  if (/Z$/.test(v)) return { value: icsUtc(ms), params: '' };
  const tzid = param(dtstart, 'TZID');
  const zone = tzid && validZone(tzid) ? tzid : fallbackTz;
  const t = new Date(ms + zoneOffset(zone, ms) * 60000);
  const value = `${t.getUTCFullYear()}${pad(t.getUTCMonth() + 1)}${pad(t.getUTCDate())}T${pad(t.getUTCHours())}${pad(t.getUTCMinutes())}${pad(t.getUTCSeconds())}`;
  return { value, params: tzid ? `;TZID=${/[;:,]/.test(tzid) ? `"${tzid}"` : tzid}` : '' };
}

// A DTSTART/DTEND/DUE property -> { ms, allDay, tz }.
export function readTime(p, fallbackTz = 'UTC') {
  if (!p) return null;
  const v = p.value.trim();
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (dateOnly || param(p, 'VALUE') === 'DATE') {
    const m = /^(\d{4})(\d{2})(\d{2})/.exec(v);
    return { allDay: true, y: +m[1], mo: +m[2], d: +m[3], ms: Date.UTC(+m[1], +m[2] - 1, +m[3]) };
  }
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v);
  if (!m) return null;
  const f = [+m[1], +m[2], +m[3], +m[4], +m[5], +m[6]];
  if (m[7]) return { allDay: false, ms: Date.UTC(f[0], f[1] - 1, f[2], f[3], f[4], f[5]), tz: 'UTC' };
  let tz = param(p, 'TZID') || fallbackTz;
  if (!validZone(tz)) tz = fallbackTz;
  return { allDay: false, ms: zonedToUtc(...f, tz), tz };
}

// What a person or model typed -> { ms } or { allDay, y, mo, d }.
export function readInput(value, tz) {
  const s = String(value || '').trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return { allDay: true, y: +m[1], mo: +m[2], d: +m[3], ms: Date.UTC(+m[1], +m[2] - 1, +m[3]) };
  m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:?\d{2})?$/.exec(s);
  if (!m) throw new Error(`Times must look like 2026-12-20T14:30 or 2026-12-20, got "${value}"`);
  const f = [+m[1], +m[2], +m[3], +m[4], +m[5], +(m[6] || 0)];
  if (m[7]) {
    if (m[7] === 'Z') return { allDay: false, ms: Date.UTC(f[0], f[1] - 1, f[2], f[3], f[4], f[5]) };
    const o = /([+-])(\d{2}):?(\d{2})/.exec(m[7]);
    const off = (o[1] === '-' ? -1 : 1) * (+o[2] * 60 + +o[3]);
    return { allDay: false, ms: Date.UTC(f[0], f[1] - 1, f[2], f[3], f[4], f[5]) - off * 60000 };
  }
  return { allDay: false, ms: zonedToUtc(...f, tz) };
}

export function durationMs(v) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(v || '').trim());
  if (!m) return 0;
  const ms = (((+m[2] || 0) * 7 + (+m[3] || 0)) * 86400 + (+m[4] || 0) * 3600 + (+m[5] || 0) * 60 + (+m[6] || 0)) * 1000;
  return m[1] === '-' ? -ms : ms;
}

// ---------- repeating events ----------

const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

// Start times (UTC ms) of a repeating event's occurrences that begin in [from, to).
// Covers FREQ DAILY/WEEKLY/MONTHLY/YEARLY with INTERVAL, COUNT, UNTIL, BYDAY (weekly)
// and BYMONTHDAY (monthly), and EXDATE. Wall-clock times stay put across DST.
export function occurrences(start, rruleValue, exdates, from, to, tz, limit = 500) {
  const r = Object.fromEntries(
    String(rruleValue)
      .split(';')
      .map((kv) => kv.split('='))
      .map(([k, v]) => [k.toUpperCase(), v]),
  );
  const freq = r.FREQ;
  const interval = Math.max(1, +r.INTERVAL || 1);
  const count = r.COUNT ? +r.COUNT : Infinity;
  const until = r.UNTIL ? readTime({ value: r.UNTIL, params: '' }, tz)?.ms ?? Infinity : Infinity;
  const zone = start.allDay ? 'UTC' : start.tz || tz;
  const base = new Date(start.ms + zoneOffset(zone, start.ms) * 60000); // wall clock as UTC fields
  const wall = [base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate(), base.getUTCHours(), base.getUTCMinutes(), base.getUTCSeconds()];
  const toMs = (y, mo, d) => (start.allDay ? Date.UTC(y, mo, d) : zonedToUtc(y, mo + 1, d, wall[3], wall[4], wall[5], zone));
  const ex = new Set(exdates);
  const out = [];
  let n = 0;
  const consider = (ms) => {
    if (ms < start.ms) return true;
    if (ms > until || n >= count) return false;
    n++;
    if (ms >= from && ms < to && !ex.has(ms)) out.push(ms);
    return ms < to && out.length < limit;
  };
  const byday = (r.BYDAY || '').split(',').filter(Boolean).map((x) => DAYS.indexOf(x.slice(-2)));
  for (let i = 0; i < 5000; i++) {
    let batch = [];
    if (freq === 'DAILY') {
      const t = new Date(Date.UTC(wall[0], wall[1], wall[2] + i * interval));
      batch = [toMs(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate())];
    } else if (freq === 'WEEKLY') {
      const weekStart = new Date(Date.UTC(wall[0], wall[1], wall[2] - new Date(Date.UTC(wall[0], wall[1], wall[2])).getUTCDay() + i * 7 * interval));
      const days = byday.length ? byday.filter((d) => d >= 0).sort() : [new Date(Date.UTC(wall[0], wall[1], wall[2])).getUTCDay()];
      batch = days.map((d) => {
        const t = new Date(weekStart.getTime() + d * 86400000);
        return toMs(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
      });
    } else if (freq === 'MONTHLY') {
      const y = wall[0] + Math.floor((wall[1] + i * interval) / 12);
      const mo = (wall[1] + i * interval) % 12;
      const dim = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
      const days = r.BYMONTHDAY ? r.BYMONTHDAY.split(',').map(Number).map((d) => (d < 0 ? dim + d + 1 : d)) : [wall[2]];
      batch = days.filter((d) => d >= 1 && d <= dim).sort((a, b) => a - b).map((d) => toMs(y, mo, d));
    } else if (freq === 'YEARLY') {
      const y = wall[0] + i * interval;
      const dim = new Date(Date.UTC(y, wall[1] + 1, 0)).getUTCDate();
      batch = wall[2] <= dim ? [toMs(y, wall[1], wall[2])] : [];
    } else {
      return start.ms >= from && start.ms < to ? [start.ms] : [];
    }
    for (const ms of batch) if (!consider(ms)) return out;
  }
  return out;
}

export function exdatesOf(comp, tz) {
  const out = [];
  for (const p of props(comp, 'EXDATE')) {
    for (const v of p.value.split(',')) {
      const t = readTime({ value: v, params: p.params }, tz);
      if (t) out.push(t.ms);
    }
  }
  return out;
}

export function randomUid() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`.toUpperCase();
}
