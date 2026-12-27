/**
 * `unobase types` (docs/database/types.md) on a project's database: what Supabase's generator writes of its tables, types
 * and SQL functions. Needs Docker.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';

import { type Database, startDatabase } from '@unobase/testing';
import ts from 'typescript';

const REPOSITORY = resolve(import.meta.dirname, '../../../..');
const MAIN = resolve(import.meta.dirname, '../src/main.ts');

let db: Database;
let root: string;
let unobase: string;

before(async () => {
  db = await startDatabase();
  await db.owner.unsafe(`
    CREATE TYPE public.mood AS ENUM ('happy', 'sad');
    CREATE TYPE public.summary AS (label text, total numeric);
    CREATE TABLE public.events (id bigint PRIMARY KEY, at timestamptz NOT NULL, day date, price numeric NOT NULL, mood public.mood, data jsonb);
    CREATE VIEW public.totals AS SELECT day, sum(price) AS price FROM public.events GROUP BY day;
    CREATE FUNCTION fn.list_events(since date DEFAULT NULL) RETURNS SETOF public.events LANGUAGE sql AS $$ SELECT * FROM public.events $$;
    CREATE FUNCTION fn.clear_events() RETURNS void LANGUAGE sql AS $$ DELETE FROM public.events $$;
    CREATE FUNCTION fn.summarize(event_id bigint) RETURNS public.summary LANGUAGE sql AS $$ SELECT 'a', 1.5 $$;
    CREATE FUNCTION fn.prices() RETURNS TABLE (price numeric) LANGUAGE sql AS $$ SELECT price FROM public.events $$;
    CREATE FUNCTION fn.days() RETURNS TABLE (day date, summary public.summary, prices numeric[], data jsonb) LANGUAGE sql AS $$ SELECT NULL::date, NULL::public.summary, NULL::numeric[], NULL::jsonb $$;
    COMMENT ON FUNCTION fn.days() IS E'The days.\\n@notNull day';
    CREATE FUNCTION fn.how_many() RETURNS TABLE (events bigint) LANGUAGE sql BEGIN ATOMIC SELECT count(*) FROM public.events; END;
    CREATE FUNCTION fn.last_event() RETURNS SETOF public.events ROWS 1 LANGUAGE sql AS $$ SELECT * FROM public.events ORDER BY id DESC LIMIT 1 $$;
    CREATE FUNCTION fn.twice(n integer) RETURNS integer LANGUAGE sql AS $$ SELECT n * 2 $$;
    CREATE FUNCTION fn.twice(word text) RETURNS text LANGUAGE sql AS $$ SELECT word || word $$;
    CREATE FUNCTION fn.unnamed(jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT $1 $$;
    CREATE FUNCTION fn.writes() RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$;
    COMMENT ON FUNCTION fn.writes() IS '@method get';
    CREATE FUNCTION public.helper(integer) RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$`);
  // Inside the repository's node_modules, for the client's types.
  root = mkdtempSync(join(tmpdir(), 'unobase-types-'));
  unobase = join(root, 'unobase');
  mkdirSync(unobase);
  writeFileSync(join(unobase, 'unobase.yaml'), 'project: shop\ntypes:\n  out: ../shared/types.ts\n');
  local();
});

after(async () => {
  rmSync(root, { recursive: true, force: true });
  await db?.stop();
});

/** This machine's settings: the test's database. */
function local(changed: { port?: string; password?: string } = {}): void {
  const { container } = db;
  writeFileSync(
    join(unobase, 'unobase-local.yaml'),
    `db:
  host: ${container.getHost()}
  port: ${changed.port ?? container.getPort()}
  name: ${container.getDatabase()}
  migration-user: ${container.getUsername()}
  migration-password: ${changed.password ?? container.getPassword()}
  ssl: disable
`,
  );
}

function types(...args: string[]): { code: number | null; output: string } {
  const run = spawnSync(process.execPath, [MAIN, 'types', ...args], { cwd: unobase, encoding: 'utf8' });
  return { code: run.status, output: run.stdout + run.stderr };
}

/** The errors of `code`, a file of an app or of its backend, with the generated types next to it. */
function errors(code: string): string[] {
  const app = join(root, 'shared', 'app.ts');
  writeFileSync(app, code);
  const program = ts.createProgram([app], {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowImportingTsExtensions: true,
    lib: ['lib.esnext.d.ts', 'lib.dom.d.ts'],
    types: ['node'],
    typeRoots: [join(REPOSITORY, 'node_modules/@types')],
    skipLibCheck: true,
    paths: {
      '@unobase/client': [join(REPOSITORY, 'framework/packages/client/src/index.ts')],
      '@unobase/core': [join(REPOSITORY, 'framework/packages/core/src/index.ts')],
    },
  });
  return ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
}

test("the database's types, by Supabase's generator: they type the client's calls and the backend's rows", () => {
  const { code, output } = types();
  assert.equal(code, 0, output);
  assert.match(output, /^Wrote \.\.\/shared\/types\.ts$/m);
  const source = readFileSync(join(root, 'shared', 'types.ts'), 'utf8');
  assert.match(source, /^\/\/ Generated by `unobase types`/);
  assert.match(source, /^export type Database = \{/m);
  // The database's, and nothing after them; the project's, not the framework's nor Flyway's.
  assert.match(source, /^export const Constants = \{[^]*?^\} as const\n$/m);
  assert.doesNotMatch(source, /^ {2}ub: |flyway/m);
  assert.deepEqual(
    errors(`
import { createClient } from '@unobase/client';
import type { CompositeTypes, Database, Enums, Tables } from './types.ts';
const client = createClient<Database>();
export const events: Tables<'events'>[] = await client.rpc('list_events');
export const some = await client.rpc('list_events', { since: '2026-12-18' });
export const at: string = some[0]!.at;
export const price: number = some[0]!.price;
export const day: string | null = some[0]!.day;
export const mood: 'happy' | 'sad' | null = some[0]!.mood satisfies Enums<'mood'> | null;
export const total: Tables<'totals'>['price'] = 1;
export const summary: CompositeTypes<'summary'> = await client.rpc('summarize', { event_id: 1 });
// A route of the project's own, with a type of its own.
interface EventDetails { event: Tables<'events'>; total: number }
export const details: EventDetails = await client.get<EventDetails>('/api/events/1');`),
    [],
  );
  for (const wrong of [`client.rpc('nothing')`, `client.rpc('summarize')`, `client.rpc('summarize', { event_id: 'a' })`]) {
    assert.equal(errors(`import { createClient } from '@unobase/client';\nimport type { Database } from './types.ts';\nconst client = createClient<Database>();\nvoid ${wrong};`).length, 1, wrong);
  }
});

test("the functions the API has, no other, and what they answer", () => {
  const { code, output } = types();
  assert.equal(code, 0, output);
  const client = `import { createClient } from '@unobase/client';\nimport type { Database } from './types.ts';\nconst client = createClient<Database>();\n`;
  assert.deepEqual(errors(`${client}
export const price: { price: number | null }[] = await client.rpc('prices');
const [day] = await client.rpc('days');
export const known: string = day!.day; // @notNull
export const label: string | null | undefined = day!.summary?.label;
export const most: number = Math.max(...(day!.prices ?? []));
export const events: number = (await client.rpc('how_many'))[0]!.events; // a count
export const at: string = (await client.rpc('last_event'))[0]!.at;`), []);
  // The columns of RETURNS TABLE may be null, but those.
  for (const wrong of [`(await client.rpc('prices'))[0]!.price.toFixed()`, `(await client.rpc('days'))[0]!.summary.label`, `(await client.rpc('days'))[0]!.prices.length`]) {
    assert.deepEqual(errors(`${client}void ${wrong};`), ["Object is possibly 'null'."], wrong);
  }
  for (const [wrong, why] of [
    [`client.rpc('twice', { n: 1 })`, 'overloaded name'],
    [`client.rpc('unnamed')`, 'all arguments must have a name'],
    [`client.rpc('writes')`, 'none of its @method methods can be answered'],
  ] as const) {
    assert.equal(errors(`${client}void ${wrong};`).length, 1, wrong);
    const name = /'(\w+)'/.exec(wrong)![1];
    assert.ok(output.includes(`fn.${name} is not exposed (${why})`), output);
  }
});

test('declared once, they type ub.db.fn: the names, the arguments and the results', () => {
  const backend = `
import type { Unobase } from '@unobase/core';
import type { CompositeTypes, Database, Tables } from './types.ts';
declare module '@unobase/core' {
  interface ProjectTypes {
    database: Database;
  }
}
declare const ub: Unobase;`;
  assert.deepEqual(
    errors(`${backend}
export const events: Tables<'events'>[] = await ub.db.fn.list_events();
export const some = await ub.db.fn.list_events({ since: '2026-12-18' });
export const at: string = some[0]!.at;
export const day: string | null = some[0]!.day;
export const nothing: undefined = await ub.db.fn.clear_events();
export const summary: CompositeTypes<'summary'> = await ub.db.fn.summarize({ event_id: 1 });`),
    [],
  );
  for (const wrong of ['ub.db.fn.nothing()', 'ub.db.fn.summarize()', `ub.db.fn.summarize({ event_id: 'a' })`, 'ub.db.fn.clear_events({ all: true })']) {
    assert.equal(errors(`${backend}\nvoid ${wrong};`).length, 1, wrong);
  }
});

test('the same file in each --out; --check: up to date, or what to run', () => {
  const out = ['--out', 'a/types.ts', '--out', '../b/types.ts'];
  assert.equal(types(...out, '--check').code, 1);
  assert.equal(existsSync(join(unobase, 'a')), false);
  assert.equal(types(...out).code, 0);
  assert.equal(readFileSync(join(unobase, 'a', 'types.ts'), 'utf8'), readFileSync(join(root, 'b', 'types.ts'), 'utf8'));
  assert.equal(types(...out, '--check').code, 0);
  writeFileSync(join(root, 'b', 'types.ts'), 'old');
  const { code, output } = types(...out, '--check');
  assert.equal(code, 1);
  assert.match(output, /^unobase: \.\.\/b\/types\.ts is not up to date with the database: run unobase types$/m);
});

test("what it can't do: why, in a line, and no file", () => {
  const refused = (message: RegExp) => {
    const { code, output } = types('--out', 'none/types.ts');
    assert.equal(code, 1, output);
    assert.match(output, message);
    assert.doesNotMatch(output, /\n\s+at |node:internal/);
    assert.equal(existsSync(join(unobase, 'none')), false);
  };
  try {
    local({ port: '1' });
    refused(/The local database, at \S+:1: nothing answers there\. unobase up starts and migrates it$/m);
    local({ password: 'other' });
    refused(/The local database, at \S+:\d+: password authentication failed for user "[^"]+"\. unobase up starts and migrates it$/m);
  } finally {
    local();
  }
});
