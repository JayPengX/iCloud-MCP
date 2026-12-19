// A tiny XML reader for WebDAV replies: elements by local name (namespace
// prefixes dropped), text with entities decoded. Enough for multistatus bodies.

export function decodeXmlText(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (all, e) => {
    const l = e.toLowerCase();
    if (l === 'amp') return '&';
    if (l === 'lt') return '<';
    if (l === 'gt') return '>';
    if (l === 'quot') return '"';
    if (l === 'apos') return "'";
    try {
      return String.fromCodePoint(l[1] === 'x' ? parseInt(l.slice(2), 16) : parseInt(l.slice(1), 10));
    } catch {
      return all;
    }
  });
}

export function parseXml(src) {
  const root = { name: '#root', children: [], text: '' };
  const stack = [root];
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(src))) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.text += m[1];
    else if (m[6] !== undefined) top.text += decodeXmlText(m[6]);
    else if (m[3]) {
      const local = m[3].replace(/^.*:/, '').toLowerCase();
      if (m[2] === '/') {
        for (let i = stack.length - 1; i > 0; i--) {
          if (stack[i].name === local) {
            stack.length = i;
            break;
          }
        }
      } else {
        const attrs = {};
        for (const a of m[4].matchAll(/([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1].replace(/^.*:/, '').toLowerCase()] = decodeXmlText(a[2] ?? a[3]);
        const el = { name: local, attrs, children: [], text: '' };
        top.children.push(el);
        if (!m[5]) stack.push(el);
      }
    }
  }
  return root;
}

export function find(el, name) {
  if (!el) return null;
  for (const c of el.children) {
    if (c.name === name) return c;
    const f = find(c, name);
    if (f) return f;
  }
  return null;
}

export function findAll(el, name, out = []) {
  if (!el) return out;
  for (const c of el.children) {
    if (c.name === name) out.push(c);
    else findAll(c, name, out);
  }
  return out;
}

export function textOf(el) {
  if (!el) return '';
  return (el.text + el.children.map(textOf).join('')).trim();
}

// multistatus -> [{ href, status, props: { localName: element } }] using only 2xx propstats.
export function multistatus(xml) {
  const doc = parseXml(xml);
  return findAll(doc, 'response').map((r) => {
    const props = {};
    for (const ps of r.children.filter((c) => c.name === 'propstat')) {
      const st = textOf(ps.children.find((c) => c.name === 'status'));
      if (st && !/\s2\d\d\s/.test(st + ' ')) continue;
      const prop = ps.children.find((c) => c.name === 'prop');
      for (const p of prop?.children || []) props[p.name] = p;
    }
    return {
      href: textOf(r.children.find((c) => c.name === 'href')),
      status: textOf(r.children.find((c) => c.name === 'status')),
      props,
    };
  });
}

export function escapeXml(s) {
  return String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);
}
