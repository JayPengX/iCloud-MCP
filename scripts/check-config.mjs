// Refuses to deploy if a secret has been written into the Wrangler config as a
// plain-text variable. A Worker can't tell a Secret from a plain-text variable at
// run time (both arrive as strings), so this check runs before every deploy instead.
import { existsSync, readFileSync } from 'node:fs';

export const SECRET_NAMES = ['ICLOUD_USERNAME', 'ICLOUD_APP_PASSWORD', 'TOKEN_SECRET', 'API_TOKEN'];

// Returns the secret names found in [vars] (or [env.*.vars]) of a wrangler.toml text,
// or in "vars" of a wrangler.json(c) text.
export function plainSecrets(text, kind = 'toml') {
  const found = new Set();
  if (kind === 'toml') {
    let inVars = false;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/#.*$/, '').trim();
      if (!line) continue;
      const table = /^\[\[?\s*([^\]]+?)\s*\]\]?$/.exec(line);
      if (table) {
        inVars = /(^|\.)vars$/.test(table[1].replace(/["']/g, ''));
        continue;
      }
      for (const name of SECRET_NAMES) {
        // vars.NAME = "...", or NAME = "..." inside a vars table, or vars = { NAME = "..." }
        const inline = new RegExp(`(^|[\\s{,.])["']?${name}["']?\\s*=`).test(line);
        if (inline && (inVars || /(^|\.)vars\s*[.=]/.test(line))) found.add(name);
      }
    }
  } else {
    const clean = text.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    const scan = (obj) => {
      if (!obj || typeof obj !== 'object') return;
      if (obj.vars && typeof obj.vars === 'object') for (const n of SECRET_NAMES) if (n in obj.vars) found.add(n);
      if (obj.env && typeof obj.env === 'object') for (const e of Object.values(obj.env)) scan(e);
    };
    try {
      scan(JSON.parse(clean.replace(/,\s*([}\]])/g, '$1')));
    } catch {}
  }
  return [...found];
}

function main() {
  const problems = [];
  for (const [file, kind] of [['wrangler.toml', 'toml'], ['wrangler.json', 'json'], ['wrangler.jsonc', 'json']]) {
    if (!existsSync(file)) continue;
    for (const name of plainSecrets(readFileSync(file, 'utf8'), kind)) problems.push(`${file}: ${name}`);
  }
  if (problems.length) {
    console.error('Stopped: these must be Secrets, not plain-text variables in the Wrangler config:');
    for (const p of problems) console.error('  ' + p);
    console.error('Remove them from the file and run: npx wrangler secret put <NAME>');
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
