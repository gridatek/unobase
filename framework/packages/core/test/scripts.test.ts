import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

import { compareVersions, findScripts, locations, versionKey } from '../../core/src/migrations/scripts.ts';

function dbFolder(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'unobase-db-'));
  for (const [path, content] of Object.entries(files)) {
    const file = join(root, ...path.split('/'));
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, content);
  }
  return root;
}

test('locations are the same as the migrate step', () => {
  assert.deepEqual(
    locations('/p/db', 'staging').map((l) => l.replaceAll('\\', '/')),
    ['migrations', 'functions', 'seeds/shared', 'seeds/staging'].map((f) => `/p/db/${f}`),
  );
  // Seeds never run in production.
  assert.deepEqual(
    locations('/p/db', 'production').map((l) => l.replaceAll('\\', '/')),
    ['migrations', 'functions'].map((f) => `/p/db/${f}`),
  );
});

test('finds versioned and repeatable scripts, named like Flyway', () => {
  const db = dbFolder({
    'migrations/V1__create_auth.sql': 'CREATE TABLE a ();',
    'migrations/V1_1__add_index.sql': 'SELECT 1;',
    'migrations/notes.txt': 'not sql',
    'functions/R__2_020_hello.sql': 'SELECT 2;',
    'functions/sub/R__nested.sql': 'SELECT 3;',
    'seeds/local/R__local_data.sql': 'SELECT 4;',
    'seeds/production/R__other_env.sql': 'SELECT 5;',
  });

  const scripts = findScripts(locations(db, 'local'));

  assert.deepEqual(
    scripts.map(({ kind, version, description, script }) => ({ kind, version, description, script })),
    [
      // In file name order (the check doesn't depend on it).
      { kind: 'versioned', version: '1.1', description: 'add index', script: 'V1_1__add_index.sql' },
      { kind: 'versioned', version: '1', description: 'create auth', script: 'V1__create_auth.sql' },
      { kind: 'repeatable', version: null, description: '2 020 hello', script: 'R__2_020_hello.sql' },
      { kind: 'repeatable', version: null, description: 'nested', script: 'sub/R__nested.sql' },
      { kind: 'repeatable', version: null, description: 'local data', script: 'R__local_data.sql' },
    ],
  );
});

test('missing folders are skipped', () => {
  assert.deepEqual(findScripts(locations(dbFolder({}), 'local')), []);
});

test('a placeholder in a project script is refused', () => {
  const db = dbFolder({ 'functions/R__uses_placeholder.sql': "SELECT '${app_user}';" });
  assert.throws(() => findScripts(locations(db, 'local')), /R__uses_placeholder\.sql: placeholders/);
});

test("placeholders are allowed in callbacks (the framework's, which are not migrations)", () => {
  const db = dbFolder({ 'callbacks/beforeMigrate.sql': "SELECT '${app_user}';" });
  assert.deepEqual(findScripts([join(db, 'callbacks')]), []);
});

test('an invalid version is refused', () => {
  const db = dbFolder({ 'migrations/V1a__bad.sql': 'SELECT 1;' });
  assert.throws(() => findScripts(locations(db, 'local')), /V1a__bad\.sql: invalid version/);
});

test('versions compare like Flyway', () => {
  assert.equal(versionKey('1.0'), '1');
  assert.equal(versionKey('1.01'), '1.1');
  assert.equal(compareVersions('1.10', '1.9'), 1);
  assert.equal(compareVersions('1.0', '1'), 0);
  assert.equal(compareVersions('2', '10'), -1);
  assert.equal(compareVersions('2026.12.04.1', '2026.12.4.1'), 0);
});

test('each repeatable file carries its folder group: migrations 1, functions 2, seeds shared 3, seeds of an environment 4', () => {
  const root = resolve(import.meta.dirname, '../../../..');
  const folders = [join(root, 'framework', 'packages', 'core', 'sql')];
  for (const project of readdirSync(join(root, 'projects'))) folders.push(join(root, 'projects', project, 'unobase', 'db'));
  const wrong: string[] = [];
  for (const db of folders) {
    // By the top folder (Flyway reads subfolders too): seeds/shared/ and its subfolders 3, another seeds folder 4.
    const GROUPS: Record<string, string> = { migrations: '1', functions: '2', 'seeds/shared': '3', seeds: '4' };
    const group = (folder: string): string => {
      const [top, sub] = folder.split('/');
      return GROUPS[top === 'seeds' && sub === 'shared' ? 'seeds/shared' : top!]!;
    };
    const walk = (folder: string): void => {
      const path = join(db, ...folder.split('/'));
      if (!existsSync(path)) return;
      for (const entry of readdirSync(path, { withFileTypes: true })) {
        if (entry.isDirectory()) walk(`${folder}/${entry.name}`);
        else if (entry.name.startsWith('R__') && !entry.name.startsWith(`R__${group(folder)}_`)) {
          wrong.push(`${db.slice(root.length + 1).replaceAll('\\', '/')}/${folder}/${entry.name}`);
        }
      }
    };
    for (const folder of ['migrations', 'functions', 'seeds']) walk(folder);
  }
  assert.deepEqual(wrong, []);
});
