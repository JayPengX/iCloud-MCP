// A scripted IMAP server behind a fake cloudflare:sockets connect().
const te = new TextEncoder();
const bin = (bytes) => Array.from(bytes, (b) => String.fromCharCode(b)).join('');
const unbin = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);

export const MESSAGES = {
  101: {
    flags: '(\\Seen)',
    date: '17-Dec-2026 09:30:00 +0800',
    raw:
      'From: =?UTF-8?B?546L5bCP5piO?= <ming@example.com>\r\nTo: Owner <owner@example.com>\r\nSubject: =?UTF-8?B?5pyD6K2w6YCa55+l?=\r\nDate: Thu, 17 Dec 2026 09:30:00 +0800\r\nMessage-ID: <a1@example.com>\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n明天下午三點開會。\r\nSee you.\r\n',
    env: '("Thu, 17 Dec 2026 09:30:00 +0800" "=?UTF-8?B?5pyD6K2w6YCa55+l?=" (("=?UTF-8?B?546L5bCP5piO?=" NIL "ming" "example.com")) (("=?UTF-8?B?546L5bCP5piO?=" NIL "ming" "example.com")) NIL (("Owner" NIL "owner" "example.com")) NIL NIL NIL "<a1@example.com>")',
  },
  102: {
    flags: '()',
    date: '18-Dec-2026 20:00:00 +0000',
    raw:
      'From: Shop <news@shop.example>\r\nTo: owner@example.com\r\nSubject: Sale\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="b1"\r\n\r\n--b1\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html><style>p{}</style><p>Hello &amp; welcome</p><a href="https://shop.example/x">Shop now</a></html>\r\n--b1\r\nContent-Type: application/pdf; name="bill.pdf"\r\nContent-Disposition: attachment; filename="bill.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERi0xLjQK\r\n--b1--\r\n',
    env: '(NIL {4}\r\nSale (("Shop" NIL "news" "shop.example")) NIL NIL ((NIL NIL "owner" "example.com")) NIL NIL NIL NIL)',
  },
  103: {
    flags: '(\\Seen)',
    date: '19-Dec-2026 08:00:00 +0800',
    raw:
      'From: Ann <ann@example.com>\r\nTo: owner@icloud.com, Bob <bob@example.com>\r\nCc: carol@example.com, Owner <owner@example.com>\r\nSubject: Trip notes\r\nMessage-ID: <t3@example.com>\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="zz"\r\n\r\n--zz\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nSee attached.\r\n--zz\r\nContent-Type: text/csv; charset=big5; name="list.csv"\r\nContent-Disposition: attachment; filename="list.csv"\r\nContent-Transfer-Encoding: base64\r\n\r\npKSk5Q==\r\n--zz\r\nContent-Type: image/png; name="map.png"\r\nContent-Disposition: attachment; filename="map.png"\r\nContent-Transfer-Encoding: base64\r\n\r\niVBORw0KGgo=\r\n--zz--\r\n',
    env: '(NIL "Trip notes" (("Ann" NIL "ann" "example.com")) (("Ann" NIL "ann" "example.com")) NIL ((NIL NIL "owner" "icloud.com")("Bob" NIL "bob" "example.com")) ((NIL NIL "carol" "example.com")("Owner" NIL "owner" "example.com")) NIL NIL "<t3@example.com>")',
  },
};

export function fakeConnect({ password = 'abcd-efgh-ijkl-mnop', literalPlus = true, log = [], hangStatus = null, smtp = null, extraBoxes = false, state = { appended: [], sentIds: [] } } = {}) {
  return function connect(addr, opts) {
    if (smtp && addr.port === 587) return smtp(addr, opts);
    let push;
    const readable = new ReadableStream({
      start(c) {
        push = (s) => c.enqueue(unbin(s));
      },
    });
    let pending = '';
    let waitingLiteral = 0;
    let collected = '';
    const send = (s) => push(s);
    queueMicrotask(() => send(`* OK [CAPABILITY IMAP4rev1 ${literalPlus ? 'LITERAL+ ' : ''}AUTH=PLAIN] Ready\r\n`));

    function handle(cmd) {
      log.push(cmd);
      const [tag, ...rest] = cmd.split(' ');
      const verb = rest.join(' ');
      const ok = (t = 'done') => send(`${tag} OK ${t}\r\n`);
      if (/^CAPABILITY/i.test(verb)) {
        send(`* CAPABILITY IMAP4rev1 MOVE UIDPLUS ${literalPlus ? 'LITERAL+' : ''}\r\n`);
        return ok();
      }
      if (/^LOGIN /i.test(verb)) {
        return verb.includes(`"${password}"`) ? ok(`[CAPABILITY IMAP4rev1 MOVE UIDPLUS${literalPlus ? ' LITERAL+' : ''}] Logged in`) : send(`${tag} NO [AUTHENTICATIONFAILED] Authentication failed.\r\n`);
      }
      if (/^LIST /i.test(verb)) {
        send('* LIST (\\HasNoChildren) "/" "INBOX"\r\n');
        send('* LIST (\\HasNoChildren \\Sent) "/" "Sent Messages"\r\n');
        send('* LIST (\\HasNoChildren) "/" "&W3hoIQ-"\r\n');
        send('* LIST (\\Noselect \\HasChildren) "/" "Parent"\r\n');
        if (extraBoxes) {
          send('* LIST (\\HasNoChildren \\Drafts) "/" "Drafts"\r\n');
          send('* LIST (\\HasNoChildren \\Trash) "/" "Deleted Messages"\r\n');
        }
        return ok();
      }
      if (/^STATUS /i.test(verb)) {
        const name = /^STATUS (".*?"|\S+)/i.exec(verb)[1];
        if (hangStatus && name.includes(hangStatus)) return; // never answers
        send(`* STATUS ${name} (MESSAGES 2 UNSEEN 1)\r\n`);
        return ok();
      }
      if (/^SELECT /i.test(verb)) {
        send('* 2 EXISTS\r\n');
        return ok('[READ-WRITE] SELECT completed');
      }
      if (/^UID STORE /i.test(verb) || /^UID MOVE /i.test(verb)) return ok();
      if (/^APPEND /i.test(verb)) {
        state.appended.push(verb);
        return ok('[APPENDUID 1 900] done');
      }
      if (/^EXAMINE /i.test(verb)) {
        send('* 2 EXISTS\r\n* OK [UIDVALIDITY 1] ok\r\n');
        return ok('[READ-ONLY] EXAMINE completed');
      }
      if (/^UID SEARCH/i.test(verb)) {
        if (/HEADER Message-ID/i.test(verb)) {
          const id = /"(<[^"]+>)"/.exec(verb)?.[1];
          send(`* SEARCH${state.sentIds.includes(id) ? ' 777' : ''}\r\n`);
          return ok();
        }
        const uidSet = /UID SEARCH UID (\S+)/i.exec(verb);
        if (uidSet) {
          send(`* SEARCH ${uidSet[1].split(',').filter((u) => MESSAGES[u]).join(' ')}\r\n`);
          return ok();
        }
        if (/UNSEEN/.test(verb)) send('* SEARCH 102\r\n');
        else if (/CHARSET UTF-8/.test(verb)) send('* SEARCH 101\r\n');
        else send('* SEARCH 101 102\r\n');
        return ok();
      }
      if (/^UID FETCH/i.test(verb)) {
        const m = /^UID FETCH (\S+) (.*)$/i.exec(verb);
        const uids = m[1].split(',').map(Number);
        let seq = 1;
        for (const uid of uids) {
          const msg = MESSAGES[uid];
          if (!msg) continue;
          let items = `UID ${uid}`;
          if (/FLAGS/.test(m[2])) items += ` FLAGS ${msg.flags}`;
          if (/INTERNALDATE/.test(m[2])) items += ` INTERNALDATE "${msg.date}"`;
          if (/RFC822\.SIZE/.test(m[2])) items += ` RFC822.SIZE ${msg.raw.length}`;
          if (/ENVELOPE/.test(m[2])) items += ` ENVELOPE ${msg.env}`;
          if (/HEADER\.FIELDS \(REFERENCES\)/.test(m[2])) items += ` BODY[HEADER.FIELDS (REFERENCES)] {32}\r\nReferences: <r0@example.com>\r\n\r\n`;
          if (/BODY\.PEEK\[\]/.test(m[2])) {
            const bytes = te.encode(msg.raw);
            items += ` BODY[] {${bytes.length}}\r\n${bin(bytes)}`;
          }
          send(`* ${seq++} FETCH (${items})\r\n`);
        }
        return ok();
      }
      if (/^LOGOUT/i.test(verb)) {
        send('* BYE bye\r\n');
        return ok();
      }
      send(`${tag} BAD unknown\r\n`);
    }

    const writable = new WritableStream({
      write(chunk) {
        pending += bin(chunk);
        for (;;) {
          if (waitingLiteral) {
            if (pending.length < waitingLiteral) return;
            collected += pending.slice(0, waitingLiteral);
            pending = pending.slice(waitingLiteral);
            waitingLiteral = 0;
            continue;
          }
          const i = pending.indexOf('\r\n');
          if (i < 0) return;
          const line = pending.slice(0, i);
          pending = pending.slice(i + 2);
          const lit = /\{(\d+)(\+?)\}$/.exec(line);
          if (lit) {
            collected += line.replace(/\{\d+\+?\}$/, '"<lit>"');
            waitingLiteral = Number(lit[1]);
            if (!lit[2]) send('+ go ahead\r\n');
            continue;
          }
          const cmd = collected + line;
          collected = '';
          handle(cmd);
        }
      },
    });
    return { readable, writable, close: async () => {} };
  };
}
