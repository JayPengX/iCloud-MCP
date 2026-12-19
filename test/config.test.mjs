import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { plainSecrets } from '../scripts/check-config.mjs';

test('the shipped wrangler.toml has no secrets in [vars]', () => {
  assert.deepEqual(plainSecrets(readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8')), []);
});

test('finds secrets written as plain-text variables', () => {
  assert.deepEqual(plainSecrets('[vars]\nICLOUD_APP_PASSWORD = "x"\nIMAP_HOST = "a"\n'), ['ICLOUD_APP_PASSWORD']);
  assert.deepEqual(plainSecrets('[env.prod.vars]\n"ICLOUD_USERNAME" = "x"\n'), ['ICLOUD_USERNAME']);
  assert.deepEqual(plainSecrets('vars = { TOKEN_SECRET = "x" }\n'), ['TOKEN_SECRET']);
  assert.deepEqual(plainSecrets('vars.ICLOUD_APP_PASSWORD = "x"\n'), ['ICLOUD_APP_PASSWORD']);
  assert.deepEqual(plainSecrets('[vars]\nIMAP_HOST = "a"\n[[kv_namespaces]]\nbinding = "STATE"\n# ICLOUD_APP_PASSWORD = "x"\n'), []);
  assert.deepEqual(plainSecrets('{ "vars": { "ICLOUD_USERNAME": "x" }, // note\n "env": { "p": { "vars": { "TOKEN_SECRET": "y", } } } }', 'json').sort(), ['ICLOUD_USERNAME', 'TOKEN_SECRET']);
});
