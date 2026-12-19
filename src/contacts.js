// Contacts over iCloud CardDAV (vCard 3.0).
import { Dav, DavError } from './dav.js';
import { findAll, textOf } from './xml.js';
import { foldLine, randomUid } from './ical.js';

const ACTS = 'This changes the real iCloud account: it shows up on every device signed in to it.';

const phoneOrEmail = {
  type: 'array',
  items: {
    type: 'object',
    properties: { value: { type: 'string' }, label: { type: 'string', description: 'home, work, mobile, iphone, main, other…' } },
    required: ['value'],
    additionalProperties: false,
  },
};
const contactFields = {
  first_name: { type: 'string' },
  last_name: { type: 'string' },
  nickname: { type: 'string' },
  organization: { type: 'string' },
  job_title: { type: 'string' },
  emails: { ...phoneOrEmail, description: 'Replaces every email when given.' },
  phones: { ...phoneOrEmail, description: 'Replaces every phone number when given.' },
  birthday: { type: 'string', description: 'YYYY-MM-DD. Empty string removes it.' },
  note: { type: 'string', description: 'Empty string removes it.' },
};

export const CONTACT_TOOLS = [
  {
    name: 'search_contacts',
    title: 'Search contacts',
    description: 'Find iCloud contacts whose name, email, phone or company contains the text. With no text it lists contacts alphabetically.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        group: { type: 'string', description: 'Only contacts in this group (name or id from list_contact_groups).' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Default 25.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'list_contact_groups',
    title: 'List contact groups',
    description: 'List the groups in iCloud Contacts (like Family or Class) and how many contacts each holds.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'get_contact',
    title: 'Read a contact',
    description: 'Read every detail of one contact by its id from search_contacts.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'create_contact',
    title: 'Create a contact',
    description: `Add a contact to iCloud Contacts. Give at least a name or a company. ${ACTS}`,
    inputSchema: { type: 'object', properties: contactFields, additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'update_contact',
    title: 'Change a contact',
    description: `Change some details of a contact; anything you leave out stays as it is. ${ACTS}`,
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, ...contactFields }, required: ['id'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'delete_contact',
    title: 'Delete a contact',
    description: `Delete a contact. It cannot be brought back. ${ACTS}`,
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'change_contact_group',
    title: 'Add to or remove from a group',
    description: `Add contacts to a group or take them out of it. The contacts themselves are not changed or deleted. ${ACTS}`,
    inputSchema: {
      type: 'object',
      properties: {
        group: { type: 'string', description: 'Group name or id from list_contact_groups.' },
        add: { type: 'array', items: { type: 'string' }, maxItems: 100, description: 'Contact ids to add.' },
        remove: { type: 'array', items: { type: 'string' }, maxItems: 100, description: 'Contact ids to take out.' },
      },
      required: ['group'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
];

// ---------- vCard ----------

const isGroup = (card) => card.some((p) => p.name === 'X-ADDRESSBOOKSERVER-KIND' && /group/i.test(p.value));
const cardUid = (card) => card.find((p) => p.name === 'UID')?.value?.trim();

export function parseVcard(text) {
  const lines = String(text).replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const out = [];
  for (const line of lines) {
    const m = /^(?:([\w-]+)\.)?([A-Za-z0-9-]+)((?:;[^:]*)?):(.*)$/.exec(line);
    if (!m) continue;
    out.push({ group: m[1] || null, name: m[2].toUpperCase(), params: m[3] || '', value: m[4] });
  }
  return out;
}

const unesc = (v) => String(v || '').replace(/\\([\\;,nN])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));
const esc = (v) => String(v ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const splitStruct = (v) => String(v || '').split(/(?<!\\);/).map(unesc);

function types(params) {
  const out = [];
  for (const m of params.matchAll(/;(?:TYPE=)?([^;:=]+(?:,[^;:=]+)*)/gi)) {
    for (const t of m[1].split(',')) if (!/^(internet|pref|voice)$/i.test(t) && !t.includes('=')) out.push(t.toLowerCase());
  }
  return out;
}

function labelOf(card, p) {
  if (p.group) {
    const lab = card.find((q) => q.group === p.group && q.name === 'X-ABLABEL');
    if (lab) return unesc(lab.value).replace(/^_\$!<(.*)>!\$_$/, '$1').toLowerCase();
  }
  return types(p.params)[0];
}

export function describeCard(card, id) {
  const get = (n) => card.find((p) => p.name === n);
  const n = splitStruct(get('N')?.value);
  const org = splitStruct(get('ORG')?.value)[0];
  return {
    id,
    name: unesc(get('FN')?.value) || [n[1], n[0]].filter(Boolean).join(' ') || org || '(no name)',
    first_name: n[1] || undefined,
    last_name: n[0] || undefined,
    nickname: unesc(get('NICKNAME')?.value) || undefined,
    organization: org || undefined,
    job_title: unesc(get('TITLE')?.value) || undefined,
    emails: card.filter((p) => p.name === 'EMAIL').map((p) => ({ value: unesc(p.value), label: labelOf(card, p) })),
    phones: card.filter((p) => p.name === 'TEL').map((p) => ({ value: unesc(p.value), label: labelOf(card, p) })),
    addresses: card
      .filter((p) => p.name === 'ADR')
      .map((p) => ({ value: splitStruct(p.value).filter(Boolean).join(', '), label: labelOf(card, p) })),
    birthday: get('BDAY')?.value?.slice(0, 10) || undefined,
    urls: card.filter((p) => p.name === 'URL').map((p) => unesc(p.value)),
    note: unesc(get('NOTE')?.value) || undefined,
  };
}

const TEL_TYPES = { mobile: 'CELL', cell: 'CELL', iphone: 'IPHONE', home: 'HOME', work: 'WORK', main: 'MAIN', fax: 'FAX', other: 'OTHER' };

function applyFields(card, a, isNew) {
  const drop = (names) => {
    const groups = new Set(card.filter((p) => names.includes(p.name) && p.group).map((p) => p.group));
    return card.filter((p) => !names.includes(p.name) && !(p.group && groups.has(p.group) && p.name === 'X-ABLABEL'));
  };
  const get = (n) => card.find((p) => p.name === n);
  const n = splitStruct(get('N')?.value || ';;;;');
  while (n.length < 5) n.push('');
  if (a.last_name !== undefined) n[0] = a.last_name;
  if (a.first_name !== undefined) n[1] = a.first_name;
  const set = (name, value, params = '') => {
    card = card.filter((p) => p.name !== name);
    if (value !== null && value !== undefined && value !== '') card.push({ group: null, name, params, value });
  };
  if (a.first_name !== undefined || a.last_name !== undefined || isNew) set('N', n.map(esc).join(';'));
  if (a.organization !== undefined) set('ORG', a.organization ? esc(a.organization) : null);
  if (a.job_title !== undefined) set('TITLE', a.job_title ? esc(a.job_title) : null);
  if (a.nickname !== undefined) set('NICKNAME', a.nickname ? esc(a.nickname) : null);
  if (a.note !== undefined) set('NOTE', a.note ? esc(a.note) : null);
  if (a.birthday !== undefined) {
    if (a.birthday && !/^\d{4}-\d{2}-\d{2}$/.test(a.birthday)) throw new Error('birthday must look like 2008-05-17');
    set('BDAY', a.birthday || null, a.birthday ? ';VALUE=date' : '');
  }
  if (a.emails !== undefined) {
    card = drop(['EMAIL']);
    a.emails.forEach((e, i) => {
      const t = (e.label || 'home').toUpperCase();
      card.push({ group: null, name: 'EMAIL', params: `;type=INTERNET;type=${/^(HOME|WORK|OTHER)$/.test(t) ? t : 'OTHER'}${i === 0 ? ';type=pref' : ''}`, value: esc(e.value) });
    });
  }
  if (a.phones !== undefined) {
    card = drop(['TEL']);
    a.phones.forEach((ph, i) => {
      const t = TEL_TYPES[(ph.label || 'mobile').toLowerCase()] || 'OTHER';
      card.push({ group: null, name: 'TEL', params: `;type=${t};type=VOICE${i === 0 ? ';type=pref' : ''}`, value: esc(ph.value) });
    });
  }
  const fn = [n[1], n[0]].filter(Boolean).join(' ') || unesc(get('ORG')?.value || '') || (a.organization ?? '');
  if (a.first_name !== undefined || a.last_name !== undefined || a.organization !== undefined || isNew) set('FN', esc(fn || ' '));
  return card;
}

function serializeCard(card) {
  const body = card.filter((p) => !['BEGIN', 'END'].includes(p.name));
  const ver = body.find((p) => p.name === 'VERSION');
  const rest = body.filter((p) => p.name !== 'VERSION');
  const lines = ['BEGIN:VCARD', `VERSION:${ver ? ver.value : '3.0'}`, ...rest.map((p) => foldLine(`${p.group ? p.group + '.' : ''}${p.name}${p.params}:${p.value}`)), 'END:VCARD'];
  return lines.join('\r\n') + '\r\n';
}

export class Contacts {
  constructor(env, deps) {
    this.dav = new Dav({
      base: env.CARDDAV_URL || 'https://contacts.icloud.com',
      user: env.ICLOUD_USERNAME,
      pass: env.ICLOUD_APP_PASSWORD,
      fetchImpl: deps.fetch,
      kv: env.STATE,
      kind: 'carddav',
    });
  }

  async book() {
    if (this._book) return this._book;
    const home = await this.dav.home();
    const r = await this.dav.propfind(home, '<d:resourcetype/>', 1);
    const books = r.items.filter((i) => findAll(i.props.resourcetype, 'addressbook').length).map((i) => this.dav.abs(i.href, r.url));
    this._book = books[0] || new URL('card/', home).toString();
    return this._book;
  }

  async allCards() {
    return (await this.everyCard()).filter((c) => !isGroup(c.card));
  }

  async groups() {
    const all = await this.everyCard();
    const uidOf = new Map(all.filter((c) => !isGroup(c.card)).map((c) => [cardUid(c.card), c]));
    return all.filter((c) => isGroup(c.card)).map((g) => {
      const members = g.card.filter((p) => p.name === 'X-ADDRESSBOOKSERVER-MEMBER').map((p) => p.value.replace(/^urn:uuid:/i, ''));
      return { id: g.id, name: describeCard(g.card, g.id).name, members: members.map((u) => uidOf.get(u)).filter(Boolean) };
    });
  }

  async findGroup(nameOrId) {
    const want = String(nameOrId || '').trim();
    const groups = await this.groups();
    const g = groups.find((x) => x.id === want || this.dav.abs(want) === x.id) || groups.find((x) => x.name === want) || groups.find((x) => x.name.toLowerCase() === want.toLowerCase());
    if (!g) throw new Error(`No contact group "${want}". Groups: ${groups.map((x) => x.name).join(', ') || 'none'}`);
    return g;
  }

  async listGroups() {
    const groups = await this.groups();
    return { groups: groups.map((g) => ({ id: g.id, name: g.name, contacts: g.members.length })).sort((a, b) => a.name.localeCompare(b.name)) };
  }

  async changeGroup(args) {
    const g = await this.findGroup(args.group);
    const { href, etag, card, text } = await this.fetchCard(g.id);
    const uidsFor = async (ids) => {
      const out = [];
      for (const id of ids || []) out.push(cardUid((await this.fetchCard(id)).card));
      return out;
    };
    const add = await uidsFor(args.add);
    const remove = new Set(await uidsFor(args.remove));
    if (!add.length && !remove.size) throw new Error('Give contact ids to add or remove');
    const have = new Set(card.filter((p) => p.name === 'X-ADDRESSBOOKSERVER-MEMBER').map((p) => p.value.replace(/^urn:uuid:/i, '')));
    let next = card.filter((p) => !(p.name === 'X-ADDRESSBOOKSERVER-MEMBER' && remove.has(p.value.replace(/^urn:uuid:/i, ''))));
    let added = 0;
    for (const u of add) {
      if (have.has(u) || remove.has(u)) continue;
      next.push({ group: null, name: 'X-ADDRESSBOOKSERVER-MEMBER', params: '', value: `urn:uuid:${u}` });
      have.add(u);
      added++;
    }
    const removed = card.length - (next.length - added);
    await this.dav.conditional('PUT', href, { body: serializeCard(next), headers: { 'content-type': 'text/vcard; charset=utf-8' }, etag, original: text });
    this._every = null;
    return { group: g.name, added, removed, contacts: next.filter((p) => p.name === 'X-ADDRESSBOOKSERVER-MEMBER').length };
  }

  async everyCard() {
    if (this._every) return this._every;
    const book = await this.book();
    const body = '<card:addressbook-query xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav"><d:prop><d:getetag/><card:address-data/></d:prop></card:addressbook-query>';
    let items;
    try {
      items = (await this.dav.report(book, body, 1)).items;
    } catch (e) {
      if (!(e instanceof DavError) || e.status === 401) throw e;
      // Some servers want a multiget: list the hrefs first, then fetch them in batches.
      const list = await this.dav.propfind(book, '<d:getetag/>', 1);
      const hrefs = list.items.map((i) => i.href).filter((h) => /\.vcf$/i.test(h));
      items = [];
      for (let i = 0; i < hrefs.length; i += 100) {
        const mg = `<card:addressbook-multiget xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav"><d:prop><d:getetag/><card:address-data/></d:prop>${hrefs
          .slice(i, i + 100)
          .map((h) => `<d:href>${h.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</d:href>`)
          .join('')}</card:addressbook-multiget>`;
        items.push(...(await this.dav.report(book, mg, 1)).items);
      }
    }
    this._every = items.map((i) => ({ id: this.dav.abs(i.href, book), card: parseVcard(textOf(i.props['address-data'])) })).filter((c) => c.card.length);
    return this._every;
  }

  async search(args = {}) {
    const q = String(args.query || '').trim().toLowerCase();
    // Leading zeros are dropped so 0912… also finds +886 912….
    const digits = q.replace(/\D/g, '').replace(/^0+/, '');
    let cards = await this.allCards();
    if (args.group) {
      const g = await this.findGroup(args.group);
      const ids = new Set(g.members.map((m) => m.id));
      cards = cards.filter((c) => ids.has(c.id));
    }
    const all = cards.map((c) => describeCard(c.card, c.id));
    const hits = all.filter((c) => {
      if (!q) return true;
      const hay = [c.name, c.nickname, c.organization, ...c.emails.map((e) => e.value)].filter(Boolean).join('\n').toLowerCase();
      if (hay.includes(q)) return true;
      return digits.length >= 4 && c.phones.some((p) => p.value.replace(/\D/g, '').includes(digits));
    });
    hits.sort((a, b) => a.name.localeCompare(b.name));
    const limit = Math.min(200, Math.max(1, +args.limit || 25));
    return {
      total: hits.length,
      contacts: hits.slice(0, limit).map((c) => ({ id: c.id, name: c.name, organization: c.organization, emails: c.emails.map((e) => e.value), phones: c.phones.map((p) => p.value) })),
    };
  }

  async fetchCard(id) {
    const book = await this.book();
    const href = this.dav.abs(String(id));
    if (!href.startsWith(book) || !/\.vcf$/i.test(href)) throw new Error('That id is not a contact id from this server');
    const r = await this.dav.request('GET', href, { ok: [200] });
    return { href, etag: r.etag, text: r.text, card: parseVcard(r.text) };
  }

  async get(args) {
    const { href, card } = await this.fetchCard(args.id);
    return describeCard(card, href);
  }

  async create(args) {
    if (!args.first_name && !args.last_name && !args.organization) throw new Error('Give at least a first name, last name or organization');
    const uid = randomUid();
    let card = [
      { group: null, name: 'VERSION', params: '', value: '3.0' },
      { group: null, name: 'PRODID', params: '', value: '-//icloud-mcp//EN' },
      { group: null, name: 'UID', params: '', value: uid },
    ];
    card = applyFields(card, args, true);
    const href = new URL(`${uid}.vcf`, await this.book()).toString();
    await this.dav.request('PUT', href, { body: serializeCard(card), headers: { 'content-type': 'text/vcard; charset=utf-8', 'if-none-match': '*' }, ok: [200, 201, 204] });
    this._every = null;
    return { created: true, ...describeCard(card, href) };
  }

  async update(args) {
    const { href, etag, card, text } = await this.fetchCard(args.id);
    const next = applyFields(card, args, false);
    await this.dav.conditional('PUT', href, { body: serializeCard(next), headers: { 'content-type': 'text/vcard; charset=utf-8' }, etag, original: text });
    this._every = null;
    return { updated: true, ...describeCard(next, href) };
  }

  async remove(args) {
    const { href, etag, card, text } = await this.fetchCard(args.id);
    await this.dav.conditional('DELETE', href, { etag, original: text });
    this._every = null;
    return { deleted: true, id: href, name: describeCard(card, href).name };
  }
}

export async function callContactTool(c, name, args) {
  switch (name) {
    case 'search_contacts':
      return c.search(args);
    case 'get_contact':
      return c.get(args);
    case 'create_contact':
      return c.create(args);
    case 'update_contact':
      return c.update(args);
    case 'delete_contact':
      return c.remove(args);
    case 'list_contact_groups':
      return c.listGroups();
    case 'change_contact_group':
      return c.changeGroup(args);
    default:
      return undefined;
  }
}
