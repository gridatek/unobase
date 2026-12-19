/**
 * The admin frontend's build, read from its folder. Served at /admin/: admin-backend.it.ts, on the real build.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { admin, type AdminFeatureOptions } from '../src/feature.ts';
import { readPage } from '../src/page.ts';

const build = mkdtempSync(join(tmpdir(), 'admin-page-'));
after(() => rmSync(build, { recursive: true, force: true }));

test('admin() refuses an option it does not know', () => {
  const options = { pages: false } as AdminFeatureOptions;
  assert.throws(() => admin(options), /admin: unknown option "pages" \(its options: page\)/);
});

test('no build, no page', () => {
  assert.equal(readPage(build), null);
});

test('every file by its path, folders included, with its type', () => {
  mkdirSync(join(build, 'media'));
  writeFileSync(join(build, 'index.html'), '<app-root></app-root>');
  writeFileSync(join(build, 'media', 'logo.svg'), '<svg/>');
  writeFileSync(join(build, 'data.bin'), 'x');
  const files = [...readPage(build)!].map(([path, file]) => [path, file.type, new TextDecoder().decode(file.body)]);
  assert.deepEqual(files.sort(), [
    ['data.bin', 'application/octet-stream', 'x'],
    ['index.html', 'text/html; charset=utf-8', '<app-root></app-root>'],
    ['media/logo.svg', 'image/svg+xml', '<svg/>'],
  ]);
});
