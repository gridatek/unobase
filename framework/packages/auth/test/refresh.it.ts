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
    'CREATE OR REPLACE FUNCTION fn.added_later()\nRETURNS integer LANGUAGE sql STABLE AS $$ SELECT 1 $$;\n',
  );
  await db.migrate(folder);
  assert.deepEqual((await registry.find('added_later'))?.args, []);

  writeFileSync(
    file,
    'DROP FUNCTION IF EXISTS fn.added_later();\n' +
      'CREATE OR REPLACE FUNCTION fn.added_later(amount integer)\nRETURNS integer LANGUAGE sql STABLE AS $$ SELECT amount $$;\n',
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
  assert.match(lines.join('\n'), /^Unobase: exposing \d+ function\(s\) at \/api\/rpc: \[.*\]; without a login: \[hello\]$/m);
});

test('a @public that is not alone on its line: the function stays closed, with a warning', async () => {
  await db.owner.unsafe(`
    CREATE FUNCTION fn.soon_public() RETURNS integer STABLE LANGUAGE sql AS $$ SELECT 1 $$;
    COMMENT ON FUNCTION fn.soon_public() IS E'For visitors.\\n@public soon';
    CREATE FUNCTION fn.indented_public() RETURNS integer STABLE LANGUAGE sql AS $$ SELECT 1 $$;
    COMMENT ON FUNCTION fn.indented_public() IS E'For visitors.\\n  @public';
    CREATE FUNCTION fn.about_public() RETURNS integer STABLE LANGUAGE sql AS $$ SELECT 1 $$;
    COMMENT ON FUNCTION fn.about_public() IS 'Not @public: a word in a sentence.';`);
  const warnings: string[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void warnings.push(args.join(' '));
  try {
    const registry = new FunctionRegistry(dbFor(db.app), { checkIntervalMs: null });
    for (const name of ['soon_public', 'indented_public', 'about_public']) {
      assert.equal((await registry.find(name))?.public, false, name);
    }
  } finally {
    console.warn = warn;
    await db.owner`DROP FUNCTION fn.soon_public(), fn.indented_public(), fn.about_public()`;
  }
  assert.deepEqual(warnings.sort(), [
    'Unobase: fn.indented_public: "  @public" is not the hint: write @public alone, at the start of its line; the function still needs a login',
    'Unobase: fn.soon_public: "@public soon" is not the hint: write @public alone, at the start of its line; the function still needs a login',
  ]);
});

test("a @max-body-size-kb that isn't one size: the function keeps the setting's limit, with a warning", async () => {
  const comments: Record<string, string> = {
    size_ok: 'Imports.\n@max-body-size-kb 10240',
    size_word: 'Not @max-body-size-kb 5: in a sentence.',
    size_unit: '@max-body-size-kb 10mb',
    size_none: '@max-body-size-kb',
    size_zero: '@max-body-size-kb 0',
    size_over: '@max-body-size-kb 102401',
    size_indented: ' @max-body-size-kb 5',
    size_name: '@max-body-size 5',
    size_twice: '@max-body-size-kb 5\n@max-body-size-kb 6',
    size_get: '@method get\n@max-body-size-kb 10',
    size_get_post: '@method get, post\n@max-body-size-kb 10',
  };
  for (const [name, comment] of Object.entries(comments)) {
    await db.owner.unsafe(`CREATE FUNCTION fn.${name}() RETURNS integer STABLE LANGUAGE sql AS $$ SELECT 1 $$;
      COMMENT ON FUNCTION fn.${name}() IS '${comment}'`);
  }
  const warnings: string[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void warnings.push(args.join(' '));
  try {
    const registry = new FunctionRegistry(dbFor(db.app), { checkIntervalMs: null });
    const sizes: Record<string, number> = { size_ok: 10240, size_get_post: 10 };
    for (const name of Object.keys(comments)) {
      assert.equal((await registry.find(name))?.maxBodySizeKb, sizes[name], name);
    }
  } finally {
    console.warn = warn;
    for (const name of Object.keys(comments)) await db.owner.unsafe(`DROP FUNCTION fn.${name}()`);
  }
  const not = (name: string, line: string) =>
    `Unobase: fn.${name}: "${line}" is not the hint: write @max-body-size-kb and a number of KB (1 to 102400), alone on one line; the function keeps apps.<name>.max-body-size-kb`;
  assert.deepEqual(warnings.sort(), [
    'Unobase: fn.size_get: @max-body-size-kb limits nothing: the function only answers GET, which has no body',
    not('size_indented', ' @max-body-size-kb 5'),
    not('size_name', '@max-body-size 5'),
    not('size_none', '@max-body-size-kb'),
    not('size_over', '@max-body-size-kb 102401'),
    'Unobase: fn.size_twice: @max-body-size-kb is written 2 times: keep one; until then, the function keeps apps.<name>.max-body-size-kb',
    not('size_unit', '@max-body-size-kb 10mb'),
    not('size_zero', '@max-body-size-kb 0'),
  ]);
});

test('a database made again (db-reset), with as many scripts: the list is read again', async () => {
  const registry = new FunctionRegistry(dbFor(db.app), { checkIntervalMs: 0 });
  const names = async () => (await registry.find('added_later'))?.args.map((arg) => arg.name);
  assert.deepEqual(await names(), ['amount']);
  writeFileSync(
    join(folder, 'functions', 'R__9_000_added_later.sql'),
    'CREATE OR REPLACE FUNCTION fn.added_later(total integer)\nRETURNS integer LANGUAGE sql STABLE AS $$ SELECT total $$;\n',
  );
  const rank = async () => (await db.owner`SELECT max(installed_rank)::int AS n FROM public.flyway_schema_history`)[0]!.n;
  const before = await rank();
  await db.owner.unsafe('DROP SCHEMA fn CASCADE; DROP SCHEMA ub CASCADE; DROP SCHEMA public CASCADE');
  await db.migrate(folder);
  // As many as before: the script changed once above.
  await db.owner`UPDATE public.flyway_schema_history SET installed_rank = ${before} WHERE installed_rank = (SELECT max(installed_rank) FROM public.flyway_schema_history)`;
  assert.equal(await rank(), before);
  assert.deepEqual(await names(), ['total']);
});

test('dev mode off (no check interval): the list is read once', async () => {
  const registry = new FunctionRegistry(dbFor(db.app), { checkIntervalMs: null });
  const first = await registry.all();

  writeFileSync(
    join(folder, 'functions', 'R__9_001_added_much_later.sql'),
    'CREATE OR REPLACE FUNCTION fn.added_much_later()\nRETURNS integer LANGUAGE sql STABLE AS $$ SELECT 2 $$;\n',
  );
  await db.migrate(folder);

  assert.equal(await registry.all(), first);
  assert.ok((await new FunctionRegistry(dbFor(db.app)).all()).has('added_much_later'), 'after a restart');
});
