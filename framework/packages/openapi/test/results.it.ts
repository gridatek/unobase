/**
 * The results of the SQL functions against their types (docs/database/openapi.md, "Hints"): in dev mode, the log says
 * which function answers something else than its hints promise. Needs Docker.
 */
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { FunctionRegistry } from '@unobase/rpc';
import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

import { resultsCheck } from '../src/results.ts';

let db: Database;
let dev: RunningServer;
let prod: RunningServer;

const TAGS = '{"type": "array", "items": {"type": "string"}}';

before(async () => {
  db = await startDatabase();
  await db.owner.unsafe(`
    CREATE TYPE public.ticket AS (id integer, subject text, tags jsonb, note text);
    COMMENT ON TYPE public.ticket IS E'A ticket.\\n@notNull id, subject, tags';
    COMMENT ON COLUMN public.ticket.tags IS E'Its tags.\\n@schema ${TAGS}';

    CREATE FUNCTION fn.tickets(subject text, tags jsonb) RETURNS SETOF public.ticket LANGUAGE sql AS $$
      SELECT 1, 'kept', CAST('[]' AS jsonb), NULL UNION ALL SELECT 2, subject, tags, NULL $$;
    COMMENT ON FUNCTION fn.tickets IS '@public';

    CREATE FUNCTION fn.counts(label text, by jsonb) RETURNS TABLE (label text, by jsonb, note text) LANGUAGE sql AS $$
      SELECT label, by, CAST(NULL AS text) $$;
    COMMENT ON FUNCTION fn.counts IS
      E'@public\\n@notNull label, by\\n@schema by {"type": "object", "additionalProperties": {"type": "integer"}}';

    CREATE FUNCTION fn.settings(value jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT value $$;
    COMMENT ON FUNCTION fn.settings IS
      E'@public\\n@schema {"type": "object", "properties": {"theme": {"enum": ["light", "dark"]}}, "required": ["theme"]}';

    CREATE FUNCTION fn.names() RETURNS text[] LANGUAGE sql AS $$ SELECT ARRAY['a', NULL] $$;
    COMMENT ON FUNCTION fn.names IS '@public';
    CREATE TABLE public.places (id integer PRIMARY KEY, name text NOT NULL);
    CREATE FUNCTION fn.place() RETURNS public.places LANGUAGE sql AS $$ SELECT 1, CAST(NULL AS text) $$;
    COMMENT ON FUNCTION fn.place IS '@public';

    CREATE FUNCTION fn.find_place(wanted integer) RETURNS public.places LANGUAGE sql AS $$ SELECT 1, 'Here' WHERE wanted = 1 $$;
    COMMENT ON FUNCTION fn.find_place IS '@public';
    CREATE FUNCTION fn.place_or_none(wanted integer) RETURNS SETOF public.places LANGUAGE sql AS $$ SELECT 1, 'Here' WHERE wanted = 1 $$;
    COMMENT ON FUNCTION fn.place_or_none IS '@public';
    CREATE FUNCTION fn.label(value text) RETURNS text LANGUAGE sql AS $$ SELECT value $$;
    COMMENT ON FUNCTION fn.label IS '@public';
    CREATE FUNCTION fn.anything(value jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT value $$;
    COMMENT ON FUNCTION fn.anything IS '@public';

    CREATE FUNCTION fn.mistyped() RETURNS jsonb LANGUAGE sql AS $$ SELECT CAST('"a"' AS jsonb) $$;
    COMMENT ON FUNCTION fn.mistyped IS E'@public\\n@schema {"type": "strnig"}';

    CREATE FUNCTION fn.changing() RETURNS TABLE (a text, b text) LANGUAGE sql AS $$ SELECT NULL, NULL $$;
    COMMENT ON FUNCTION fn.changing IS E'@public\\n@notNull a';

    CREATE TYPE public.many AS (at timestamptz, local timestamp, day date, clock time, span interval, price numeric, big bigint);
    COMMENT ON TYPE public.many IS '@notNull';
    CREATE FUNCTION fn.many() RETURNS SETOF public.many LANGUAGE sql AS $$
      SELECT now(), CAST(now() AS timestamp), current_date, CAST('14:32' AS time), CAST('-1 day -2 hours' AS interval), 1.10, 9007199254740993
      UNION ALL SELECT 'infinity', '0044-03-15 BC', '10000-01-01', '00:00', '0', 0, 0 $$;
    COMMENT ON FUNCTION fn.many IS '@public';
    CREATE FUNCTION fn.nothing() RETURNS void LANGUAGE sql AS $$ SELECT NULL $$;
    COMMENT ON FUNCTION fn.nothing IS '@public';`);
  dev = await start({ env: { ...db.env(), UB_DEV_MODE: 'true' } });
  prod = await start({ env: { ...db.env(), UB_DEV_MODE: 'false' } });
});

after(async () => {
  await dev?.close();
  await prod?.close();
  await db?.stop();
});

/** What the backend writes in its log about results. */
let said: string[];
const warn = console.warn;
beforeEach(() => {
  said = [];
  console.warn = (line: string) => void said.push(line);
});
afterEach(() => (console.warn = warn));

test('a date and time says in the spec whether it has a time zone', async () => {
  const doc = (await (await fetch(`http://localhost:${dev.port}/api/openapi.json`)).json()) as any;
  const { at, local, day } = doc.components.schemas['public.many'].properties;
  assert.deepEqual([at.format, local.format, day.format], ['date-time', 'date-time-local', 'date']);
});

/** Calls a function: its answer, which the check never changes. */
async function call(name: string, args: object = {}, server = dev): Promise<unknown> {
  const response = await fetch(`http://localhost:${server.port}/api/rpc/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const text = await response.text();
  assert.equal(response.ok, true, text);
  return text && JSON.parse(text);
}

const line = (name: string, what: string) =>
  `Unobase: fn.${name} doesn't answer what its types say: ${what}. Fix the function, or its hints (https://github.com/gridatek/unobase/blob/main/docs/database/openapi.md)`;

test("a field promised @notNull that is null, a value that isn't its @schema: said, and answered all the same", async () => {
  const [, ticket] = (await call('tickets', { subject: null, tags: [] })) as object[];
  assert.deepEqual(ticket, { id: 2, subject: null, tags: [], note: null });
  assert.deepEqual(said.splice(0), [line('tickets', '1.subject must be string, got null')]);

  await call('tickets', { subject: 'a', tags: ['x', 3] });
  assert.deepEqual(said.splice(0), [line('tickets', '1.tags.1 must be string, got number')]);

  await call('counts', { label: null, by: {} });
  await call('counts', { label: null, by: {} }); // once, not at each call
  await call('counts', { label: 'a', by: { open: 'two' } });
  assert.deepEqual(said.splice(0), [
    line('counts', '0.label must be string, got null'),
    line('counts', '0.by.open must be integer, got string'),
  ]);
});

test("a json result that isn't its function's @schema", async () => {
  await call('settings', { value: 'dark' });
  await call('settings', { value: {} });
  await call('settings', { value: { theme: 'blue' } });
  assert.deepEqual(said, [
    line('settings', 'the result must be object, got string'),
    line('settings', "the result must have required property 'theme'"),
    line('settings', 'theme must be equal to one of the allowed values: light, dark'),
  ]);
});

test('what the types say without a hint: no null in an array, nor in a NOT NULL column', async () => {
  assert.deepEqual(await call('names'), ['a', null]);
  assert.deepEqual(await call('place'), { id: 1, name: null });
  assert.deepEqual(said, [line('names', '1 must be string, got null'), line('place', 'name must be string, got null')]);
});

test('a row or none, a value that is null: said once, with what to write', async () => {
  const none = (name: string, type: string) =>
    `Unobase: fn.${name} doesn't answer what its types say: the result must be ${type}, got null. Fix the function, or declare it RETURNS SETOF, an empty array when there is none (https://github.com/gridatek/unobase/blob/main/docs/database/openapi.md)`;
  assert.equal(await call('find_place', { wanted: 7 }), null);
  await call('find_place', { wanted: 8 });
  assert.equal(await call('label', { value: null }), null);
  assert.equal(await call('settings', { value: null }), null);
  assert.deepEqual(said.splice(0), [none('find_place', 'object'), none('label', 'string'), none('settings', 'object')]);

  // SETOF: an array, empty when there is none; a json without a @schema may be anything.
  assert.deepEqual(await call('place_or_none', { wanted: 7 }), []);
  assert.equal(await call('anything', { value: null }), null);
  assert.deepEqual(said, []);
});

test('nothing is said of what keeps its types, dates and numbers of every kind included', async () => {
  await call('tickets', { subject: 'a', tags: ['x'] });
  await call('counts', { label: 'a', by: { open: 2 } });
  await call('settings', { value: { theme: 'dark', more: 1 } });
  await call('many');
  await call('nothing');
  assert.deepEqual(said, []);
});

test("a @schema that isn't a JSON Schema: said once", async () => {
  assert.equal(await call('mistyped'), 'a');
  await call('mistyped');
  assert.equal(said.length, 1);
  assert.match(said[0]!, /^Unobase: fn\.mistyped's result can't be checked, its @schema isn't a JSON Schema: .*type must be equal to one of/);
});

test('a migration changes the hints: the new ones are checked', async () => {
  const migrated = async (hint: string) => {
    await db.owner.unsafe(`COMMENT ON FUNCTION fn.changing IS E'@public\\n@notNull ${hint}';
      INSERT INTO public.flyway_schema_history (installed_rank, description, type, script, installed_by, execution_time, success)
      SELECT max(installed_rank) + 1, 'hints', 'SQL', 'R__hints.sql', 'test', 0, true FROM public.flyway_schema_history`);
    await sleep(1100); // the registry looks once a second
  };
  await call('changing');
  await migrated('b');
  await call('changing');
  assert.deepEqual(
    said.filter((text) => text.includes('fn.changing')),
    [line('changing', '0.a must be string, got null'), line('changing', '0.b must be string, got null')],
  );
});

test("the check can't read the database: the answer is the same, and the next call is checked", async () => {
  const functions = new FunctionRegistry(dev.db, { checkIntervalMs: null });
  const { unsafe } = dev.db.sql;
  let lost = 0;
  const sql = Object.assign(Object.create(dev.db.sql), {
    unsafe: (...args: Parameters<typeof unsafe>) => (lost++ === 0 ? Promise.reject(new Error('connection lost')) : unsafe(...args)),
  });
  const check = resultsCheck({ ...dev.db, sql }, functions);
  await check('names', '["a", null]');
  assert.deepEqual(said.splice(0), ["Unobase: fn.names's result wasn't checked: connection lost"]);
  await check('names', '["a", null]');
  assert.deepEqual(said, [line('names', '1 must be string, got null')]);
});

test('production: no check', async () => {
  await call('tickets', { subject: null, tags: 1 }, prod);
  await call('mistyped', {}, prod);
  assert.deepEqual(said, []);
});
