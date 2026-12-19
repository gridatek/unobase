/**
 * After a migrate, new and changed functions are exposed without restarting the backend (docs/database/migrations.md).
 * Its own database: the migrations here add a function the demo's db/ folder doesn't have. Needs Docker.
 */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { type Database, startDatabase } from '@unobase/testing';

import { dbFor } from '../../core/src/db.ts';
import { FunctionRegistry } from '../../rpc/src/registry.ts';

let db: Database;
/** One db/ folder for the file: Flyway refuses to migrate if a script it applied is missing. */
let folder: string;

before(async () => {
  db = await startDatabase();
  folder = db.copyDb();
});

after(async () => {
  await db?.stop();
});

test('new and changed functions are exposed after migrating', async () => {
  const registry = new FunctionRegistry(dbFor(db.app), { checkIntervalMs: 0 });
  assert.ok(await registry.find('hello'));
  assert.equal(await registry.find('added_later'), undefined);

  // Nothing migrated: the cached list is reused.
  assert.equal(await registry.all(), await registry.all());

  const file = join(folder, 'functions', 'R__9_000_added_later.sql');
  writeFileSync(
    file,
    'CREATE OR REPLACE FUNCTION public.added_later()\nRETURNS integer LANGUAGE sql STABLE AS $$ SELECT 1 $$;\n',
  );
  await db.migrate(folder);
  assert.deepEqual((await registry.find('added_later'))?.args, []);

  writeFileSync(
    file,
    'DROP FUNCTION IF EXISTS public.added_later();\n' +
      'CREATE OR REPLACE FUNCTION public.added_later(amount integer)\nRETURNS integer LANGUAGE sql STABLE AS $$ SELECT amount $$;\n',
  );
  await db.migrate(folder);
  assert.deepEqual(
    (await registry.find('added_later'))?.args.map((arg) => arg.name),
    ['amount'],
  );
});

test('the log says which functions visitors may call, without a login', async () => {
  const lines: string[] = [];
  const log = console.log;
  console.log = (...args: unknown[]) => void lines.push(args.join(' '));
  try {
    await new FunctionRegistry(dbFor(db.app), { checkIntervalMs: null }).all();
  } finally {
    console.log = log;
  }
  assert.match(lines.join('\n'), /^Unobase: exposing \d+ function\(s\) at \/rpc: \[.*\]; without a login: \[hello\]$/m);
});

test('dev mode off (no check interval): the list is read once; refresh() reloads it', async () => {
  const registry = new FunctionRegistry(dbFor(db.app), { checkIntervalMs: null });
  const first = await registry.all();

  writeFileSync(
    join(folder, 'functions', 'R__9_001_added_much_later.sql'),
    'CREATE OR REPLACE FUNCTION public.added_much_later()\nRETURNS integer LANGUAGE sql STABLE AS $$ SELECT 2 $$;\n',
  );
  await db.migrate(folder);

  assert.equal(await registry.all(), first);
  assert.ok((await registry.refresh()).has('added_much_later'));
});
