/**
 * @unobase/core's public API (docs/get-started/backend.md, "Versions"): what a builder's backend uses, the names a
 * version promises. The pieces' and the adapters' plumbing (router, cookies, SSE, tokens, migrations…) is
 * @unobase/core/internal: the framework's own packages, released together, no promise between versions.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { test } from 'node:test';

const REPO = resolve(import.meta.dirname, '../../../..');

test("@unobase/core: the builder's names only", async () => {
  assert.deepEqual(Object.keys(await import('../src/index.ts')).sort(), ['ApiError', 'ConfigError', 'createBackend']);
});

test('@unobase/core/internal: everything the public entry has, and the plumbing', async () => {
  const internal = await import('../src/internal.ts');
  for (const name of Object.keys(await import('../src/index.ts'))) assert.ok(name in internal, name);
  for (const name of ['Router', 'Context', 'setCookie', 'streamSSE', 'readToken', 'verifyDatabase', 'loadConfig']) {
    assert.ok(name in internal, name);
  }
  const manifest = JSON.parse(readFileSync(resolve(import.meta.dirname, '../package.json'), 'utf8'));
  assert.equal(manifest.exports['./internal'], './src/internal.ts');
});

test("a builder's code never imports @unobase/core/internal: the examples and the builder backend CI starts", () => {
  const files = execFileSync('git', ['ls-files', '--', 'projects', 'tools/builder-backend.ts'], { cwd: REPO, encoding: 'utf8' })
    .split('\n')
    .filter((f) => /\.(ts|md)$/.test(f));
  const found = files.filter((f) => readFileSync(resolve(REPO, f), 'utf8').includes('@unobase/core/internal'));
  assert.deepEqual(found, []);
});
