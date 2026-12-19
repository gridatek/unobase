/**
 * GET /openapi.json and GET /docs (docs/database/openapi.md): served in dev mode only, with the demo project's functions
 * generated from PostgreSQL (framework/packages/openapi/spec/openapi-functions.sql). Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import ajv2020 from 'ajv/dist/2020.js';
import ajvFormats from 'ajv-formats';

import { CODE_KEYS } from '@unobase/core/settings';
import { loadConfig } from '../../core/src/config.ts';
import { createDb } from '../../core/src/db.ts';
import { jsonName } from '../../rpc/src/function.ts';
import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';
import { stringify } from 'yaml';

let db: Database;
let dev: RunningServer;
let prod: RunningServer;

/** The demo's own spec (docs/database/openapi.md, "Custom endpoints"). */
const DEMO_SPEC = fileURLToPath(new URL('../../../../projects/demo/backend/openapi.yaml', import.meta.url));

before(async () => {
  db = await startDatabase();
  // RETURNS TABLE: several columns (rows), and one column (values, as SETOF integer). OUT arguments: not exposed.
  await db.owner`CREATE FUNCTION public.numbered(n integer DEFAULT 2) RETURNS TABLE (num integer, label text)
    LANGUAGE sql AS $$ SELECT g, 'n' || g FROM generate_series(1, n) AS g $$`;
  await db.owner`CREATE FUNCTION public.numbers() RETURNS TABLE (num integer)
    LANGUAGE sql AS $$ SELECT generate_series(1, 2) $$`;
  await db.owner`CREATE FUNCTION public.with_out(OUT a integer, OUT b integer) LANGUAGE sql AS $$ SELECT 1, 2 $$`;
  // Hints in comments (docs/database/openapi.md): @not-null and @schema, on a composite type, its columns, and functions.
  await db.owner`CREATE TYPE protected.hinted AS (id uuid, label text, tags jsonb, note text)`;
  await db.owner`COMMENT ON TYPE protected.hinted IS E'A hinted row.\\n@not-null id, label, tags'`;
  await db.owner`COMMENT ON COLUMN protected.hinted.tags IS E'Its tags.\\n@schema {"type": "array", "items": {"type": "string"}}'`;
  await db.owner`CREATE FUNCTION public.hinted() RETURNS protected.hinted LANGUAGE sql
    AS $$ SELECT ROW(gen_random_uuid(), 'a', '["x"]', NULL)::protected.hinted $$`;
  await db.owner`CREATE FUNCTION public.tagged() RETURNS TABLE (name text, tags jsonb, note text) LANGUAGE sql
    AS $$ SELECT 'b', CAST('["y"]' AS jsonb), NULL $$`;
  await db.owner`COMMENT ON FUNCTION public.tagged() IS
    E'Tagged rows.\\n@not-null name, tags\\n@schema tags {"type": "array", "items": {"type": "string"}}'`;
  await db.owner`CREATE FUNCTION public.settings() RETURNS jsonb LANGUAGE sql
    AS $$ SELECT CAST('{"theme": "dark"}' AS jsonb) $$`;
  const settings = '{"type": "object", "properties": {"theme": {"type": "string"}}, "required": ["theme"]}';
  await db.owner.unsafe(
    `COMMENT ON FUNCTION public.settings() IS E'The settings.\\n\\nOne object.\\n@schema ${settings}'`,
  );
  await db.owner`CREATE FUNCTION public.broken() RETURNS jsonb LANGUAGE sql AS $$ SELECT CAST('1' AS jsonb) $$`;
  await db.owner`COMMENT ON FUNCTION public.broken() IS E'Broken.\\n@schema {not json'`;
  // Methods (@method): GET with its arguments in the query string, PUT, DELETE and QUERY with a body.
  await db.owner.unsafe(`
    CREATE FUNCTION public.read_tags(n integer, tags text[] DEFAULT '{}') RETURNS integer STABLE LANGUAGE sql AS $$ SELECT n $$;
    COMMENT ON FUNCTION public.read_tags(integer, text[]) IS E'Reads tags.\\n@method get, post';
    CREATE FUNCTION public.change_it(id integer) RETURNS integer LANGUAGE sql AS $$ SELECT id $$;
    COMMENT ON FUNCTION public.change_it(integer) IS E'@method put, delete';
    CREATE FUNCTION public.search_it(filter jsonb) RETURNS jsonb STABLE LANGUAGE sql AS $$ SELECT filter $$;
    COMMENT ON FUNCTION public.search_it(jsonb) IS E'@method query, post';`);
  // An enum: one named schema, referred to by the arguments and results that use it.
  await db.owner.unsafe(`
    CREATE TYPE protected.spec_mood AS ENUM ('happy', 'sad');
    COMMENT ON TYPE protected.spec_mood IS E'How it feels.\\n@not-null';
    CREATE FUNCTION public.mood_of(m protected.spec_mood) RETURNS protected.spec_mood STABLE LANGUAGE sql AS $$ SELECT m $$;
    CREATE TYPE protected.spec_nothing AS ENUM ();
    CREATE FUNCTION public.nothing_of() RETURNS protected.spec_nothing STABLE LANGUAGE sql AS $$ SELECT NULL::protected.spec_nothing $$;`);
  // numeric, in a function (the public document) and a partitioned table (unobase types: one interface, not one a partition).
  await db.owner.unsafe(`
    CREATE FUNCTION public.price_of(n bigint) RETURNS numeric STABLE LANGUAGE sql AS $$ SELECT n * 1.5 $$;
    CREATE TABLE protected.spec_events (at date NOT NULL, amount numeric NOT NULL, big bigint, local timestamp,
      clock time, span interval) PARTITION BY RANGE (at);
    CREATE TABLE protected.spec_events_2026 PARTITION OF protected.spec_events FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');
    CREATE VIEW protected.spec_totals AS SELECT at, amount FROM protected.spec_events;
    COMMENT ON VIEW protected.spec_totals IS E'Totals.\\n@not-null at';`);
  // JSON names (docs/get-started/backend.md, "Endpoints"): every kind of SQL name, in arguments, columns and a type.
  await db.owner.unsafe(`
    CREATE TYPE protected.spec_names AS (created_at timestamptz, file2_id integer, a__b integer, _private integer,
                                        trailing_ integer, "keptAsIs" integer, plain_data jsonb)`);
  await db.owner`COMMENT ON TYPE protected.spec_names IS E'Names.\\n@not-null created_at'`;
  await db.owner.unsafe(
    `COMMENT ON COLUMN protected.spec_names.plain_data IS E'@schema {"type": "object", "properties": {"keep_me": {"type": "integer"}}}'`,
  );
  await db.owner.unsafe(`
    CREATE FUNCTION public.spec_names(some_arg integer, x_1y integer DEFAULT 0)
    RETURNS TABLE (row_id integer, nested_one protected.spec_names) LANGUAGE sql
    AS $$ SELECT some_arg, ROW(now(), 2, 3, 4, 5, 6, '{"keep_me": 1}')::protected.spec_names $$`);
  await db.owner`COMMENT ON FUNCTION public.spec_names(integer, integer) IS E'Names.\\n@not-null row_id'`;
  // A table with columns of that type: its JSON and its row differ (unobase types).
  await db.owner.unsafe(
    `CREATE TABLE protected.spec_holders (main_name protected.spec_names, all_names protected.spec_names[], "keptAsIs" integer)`,
  );
  dev = await start({ env: { ...db.env(), UB_DEV_MODE: 'true', 'openapi.file': DEMO_SPEC }, handleSignals: false });
  prod = await start({ env: { ...db.env(), UB_DEV_MODE: 'false' }, handleSignals: false });
});

after(async () => {
  await dev?.close();
  await prod?.close();
  await db?.stop();
});

// CommonJS packages: the class and the plugin are their default export.
const Ajv2020 = ajv2020.default;
const addFormats = ajvFormats.default;

const url = (server: RunningServer, path: string) => `http://localhost:${server.port}${path}`;

async function document(): Promise<any> {
  const response = await fetch(url(dev, '/openapi.json'));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /^application\/json/);
  return response.json();
}

test('dev mode off: no document and no Swagger UI (404, logged in or not)', async () => {
  for (const path of ['/openapi.json', '/docs']) {
    const response = await fetch(url(prod, path));
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: 'not_found', message: 'Not found' });
  }
});

test('dev mode: Swagger UI loads the document', async () => {
  const response = await fetch(url(dev, '/docs'));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /^text\/html/);
  const html = await response.text();
  assert.match(html, /swagger-ui-dist@[\d.]+\/swagger-ui-bundle\.js/);
  assert.match(html, /url: '\/openapi\.json'/);
});

test('the fixed spec plus one path per exposed function, and nothing else', async () => {
  const doc = await document();
  assert.equal(doc.openapi, '3.2.0');
  assert.ok(doc.paths['/auth/login'], 'fixed spec');
  const functions = Object.keys(doc.paths).filter((p) => p.startsWith('/rpc/') && p !== '/rpc/{function}');
  assert.deepEqual(functions.sort(), [
    '/rpc/admin_overview',
    '/rpc/broken',
    '/rpc/change_it',
    '/rpc/create_project',
    '/rpc/delete_project',
    '/rpc/hello',
    '/rpc/hinted',
    '/rpc/list_my_projects',
    '/rpc/mood_of',
    '/rpc/my_profile',
    '/rpc/nothing_of',
    '/rpc/numbered',
    '/rpc/numbers',
    '/rpc/price_of',
    '/rpc/read_tags',
    '/rpc/search_it',
    '/rpc/set_avatar',
    '/rpc/settings',
    '/rpc/spec_names',
    '/rpc/tagged',
  ]);
});

test('hints in comments: @not-null and @schema, removed from the descriptions', async () => {
  const doc = await document();
  const operation = (name: string) => doc.paths[`/rpc/${name}`].post;
  const result = (name: string) => operation(name).responses['200'].content['application/json'].schema;
  const nullable = (schema: object) => ({ anyOf: [schema, { type: 'null' }] });
  const tags = { type: 'array', items: { type: 'string' } };

  // A composite type: @not-null on the type, @schema on a jsonb field.
  assert.deepEqual(doc.components.schemas['protected.hinted'], {
    type: 'object',
    description: 'A hinted row.',
    properties: {
      id: { type: 'string', format: 'uuid' },
      label: { type: 'string' },
      tags: { ...tags, description: 'Its tags.' },
      note: nullable({ type: 'string' }),
    },
    required: ['id', 'label', 'tags', 'note'],
    additionalProperties: false,
  });
  // RETURNS TABLE: @not-null and @schema col on the function.
  assert.deepEqual(result('tagged'), {
    type: 'array',
    items: {
      type: 'object',
      properties: { name: { type: 'string' }, tags, note: nullable({ type: 'string' }) },
      required: ['name', 'tags', 'note'],
      additionalProperties: false,
    },
  });
  assert.equal(operation('tagged').description, 'Tagged rows.');
  // A jsonb result: @schema on the function.
  assert.deepEqual(
    result('settings'),
    nullable({ type: 'object', properties: { theme: { type: 'string' } }, required: ['theme'] }),
  );
  assert.equal(operation('settings').summary, 'The settings.');
  assert.equal(operation('settings').description, 'The settings.\n\nOne object.');
  // Not JSON: said, without breaking the document.
  assert.deepEqual(result('broken'), nullable({ description: 'Not JSON: the @schema in this comment' }));
});

test('RETURNS TABLE: an array of rows of its columns (each may be null), or of values for one column', async () => {
  const doc = await document();
  const result = (name: string) => doc.paths[`/rpc/${name}`].post.responses['200'].content['application/json'].schema;
  const nullable = (schema: object) => ({ anyOf: [schema, { type: 'null' }] });
  assert.deepEqual(result('numbered'), {
    type: 'array',
    items: {
      type: 'object',
      properties: { num: nullable({ type: 'integer' }), label: nullable({ type: 'string' }) },
      required: ['num', 'label'],
      additionalProperties: false,
    },
  });
  // The table's columns are not arguments.
  assert.deepEqual(
    Object.keys(doc.paths['/rpc/numbered'].post.requestBody.content['application/json'].schema.properties),
    ['n'],
  );
  assert.deepEqual(result('numbers'), { type: 'array', items: nullable({ type: 'integer' }) });

  const call = async (name: string, args: object) =>
    (
      await fetch(url(dev, `/rpc/${name}`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
      })
    ).json();
  assert.deepEqual(await call('numbered', { n: 3 }), [
    { num: 1, label: 'n1' },
    { num: 2, label: 'n2' },
    { num: 3, label: 'n3' },
  ]);
  assert.deepEqual(await call('numbers', {}), [1, 2]);
  assert.equal((await fetch(url(dev, '/rpc/with_out'), { method: 'POST' })).status, 404);
});

test("methods (@method): an operation for each, the first the function's operationId; GET's arguments in the query", async () => {
  const doc = await document();
  const read = doc.paths['/rpc/read_tags'];
  assert.deepEqual(Object.keys(read).sort(), ['get', 'post']);
  assert.equal(read.get.operationId, 'read_tags');
  // The others: <name>.<method>, which no SQL function's name can be (read_tags_post could).
  assert.equal(read.post.operationId, 'read_tags.post');
  assert.equal(read.get.requestBody, undefined);
  assert.deepEqual(read.get.parameters, [
    { name: 'n', in: 'query', required: true, schema: { type: 'integer' } },
    { name: 'tags', in: 'query', required: false, schema: { type: 'array', items: { type: 'string' } } },
  ]);
  // The hint is not part of the description.
  assert.equal(read.get.description, 'Reads tags.');
  assert.ok(read.post.requestBody, 'POST keeps its body');
  const change = doc.paths['/rpc/change_it'];
  assert.deepEqual(Object.keys(change).sort(), ['delete', 'put']);
  assert.equal(change.put.operationId, 'change_it');
  assert.equal(change.delete.operationId, 'change_it.delete');
  assert.ok(change.delete.requestBody, 'DELETE takes its arguments from its body');
  // QUERY: an operation of OpenAPI 3.2, its arguments in the body; the main one, so the function's operationId.
  const search = doc.paths['/rpc/search_it'];
  assert.deepEqual(Object.keys(search).sort(), ['post', 'query']);
  assert.equal(search.query.operationId, 'search_it');
  assert.ok(search.query.requestBody, 'QUERY takes its arguments from its body');
});

test('an enum: a named schema, with its values in order and its comment, referred to where it is used', async () => {
  const doc = await document();
  assert.deepEqual(doc.components.schemas['protected.spec_mood'], {
    type: 'string',
    enum: ['happy', 'sad'],
    description: 'How it feels.',
  });
  const ref = { $ref: '#/components/schemas/protected.spec_mood' };
  const op = doc.paths['/rpc/mood_of'].post;
  assert.deepEqual(op.requestBody.content['application/json'].schema.properties.m, ref);
  assert.deepEqual(op.responses['200'].content['application/json'].schema, { anyOf: [ref, { type: 'null' }] });
  // Its description without the hint lines, as a table's; no values: an empty enum, nothing matches.
  assert.deepEqual(doc.components.schemas['protected.spec_nothing'], { type: 'string', enum: [] });
});

test("the public document's formats are all known to a strict Ajv with ajv-formats: numeric's is unobase types' only", async () => {
  const doc = await document();
  const ajv = new Ajv2020();
  addFormats(ajv);
  // Each format with the type it is given with (int64: integer, uuid: string).
  const formats = new Map<string, { type: unknown; format: string }>();
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') {
      const { type, format } = value as { type?: unknown; format?: unknown };
      if (typeof format === 'string') formats.set(`${String(type)} ${format}`, { type, format });
      Object.values(value).forEach(walk);
    }
  };
  walk(doc);
  assert.ok(formats.has('integer int64'), 'bigint keeps int64');
  for (const [name, schema] of formats) assert.doesNotThrow(() => ajv.compile(schema), name);
  // numeric: a number, no format.
  const price = doc.paths['/rpc/price_of'].post.responses['200'].content['application/json'].schema;
  assert.match(JSON.stringify(price), /"type":"number"/);
  assert.doesNotMatch(JSON.stringify(price), /format/);
});

test('JSON names: arguments, columns and fields as the API answers them, the same as the rpc piece', async () => {
  const doc = await document();
  const op = doc.paths['/rpc/spec_names'].post;
  const body = op.requestBody.content['application/json'].schema;
  // A jsonb object: its keys in jsonb's order.
  assert.deepEqual(Object.keys(body.properties).sort(), ['someArg', 'x1y']);
  assert.deepEqual(body.required, ['someArg']);
  const row = op.responses['200'].content['application/json'].schema.items;
  assert.deepEqual(row.required, ['rowId', 'nestedOne']);
  // @not-null names the SQL column.
  assert.deepEqual(row.properties.rowId, { type: 'integer' });
  const type = doc.components.schemas['protected.spec_names'];
  const sqlNames = ['created_at', 'file2_id', 'a__b', '_private', 'trailing_', 'keptAsIs', 'plain_data'];
  assert.deepEqual(Object.keys(type.properties).sort(), sqlNames.map(jsonName).sort());
  assert.deepEqual(type.required, sqlNames.map(jsonName));
  assert.deepEqual(type.properties.createdAt, { type: 'string', format: 'date-time' });
  // A @schema describes the column's data: as written.
  assert.deepEqual(type.properties.plainData.anyOf[0].properties, { keep_me: { type: 'integer' } });
});

test('arguments: types, defaults and comments from PostgreSQL', async () => {
  const doc = await document();

  const hello = doc.paths['/rpc/hello'].post;
  assert.equal(hello.operationId, 'hello');
  assert.deepEqual(hello.tags, ['functions']);
  assert.equal(hello.summary, 'Says hello. Callable without logging in.');
  assert.deepEqual(hello.requestBody, {
    required: false,
    content: {
      'application/json': {
        schema: { type: 'object', properties: { name: { type: 'string' } }, additionalProperties: false },
      },
    },
  });

  const remove = doc.paths['/rpc/delete_project'].post;
  assert.equal(remove.summary, 'Deletes one of my projects.');
  assert.equal(
    remove.description,
    'Deletes one of my projects.\nReturns false if there is no such project, or it belongs to someone else.',
  );
  assert.equal(remove.requestBody.required, true);
  assert.deepEqual(remove.requestBody.content['application/json'].schema, {
    type: 'object',
    properties: { projectId: { type: 'string', format: 'uuid' } },
    required: ['projectId'],
    additionalProperties: false,
  });
  assert.deepEqual(remove.responses['400'], { $ref: '#/components/responses/FunctionBadRequest' });
  assert.deepEqual(remove.responses['403'], { $ref: '#/components/responses/Forbidden' });
});

test('results: a value, a row, a set of rows; rows are shared schemas', async () => {
  const doc = await document();
  const result = (name: string) => doc.paths[`/rpc/${name}`].post.responses['200'].content['application/json'].schema;
  const projectRef = { $ref: '#/components/schemas/protected.projects' };

  // hello is answered by code in the demo (docs/contributing/architecture.md, "Moving an RPC function to code"): its path is the
  // project spec's, which replaces the generated one (a SQL function could return null; the code never does).
  assert.deepEqual(result('hello'), { type: 'string' });
  assert.deepEqual(result('delete_project'), { anyOf: [{ type: 'boolean' }, { type: 'null' }] });
  assert.deepEqual(result('create_project'), { anyOf: [projectRef, { type: 'null' }] });
  assert.deepEqual(result('list_my_projects'), { type: 'array', items: projectRef });

  assert.deepEqual(doc.components.schemas['protected.projects'], {
    type: 'object',
    description: 'A project, owned by one user.',
    properties: {
      id: { type: 'string', format: 'uuid' },
      ownerId: { type: 'string', format: 'uuid', description: 'The user who created the project.' },
      name: { type: 'string', description: 'From 1 to 200 characters.' },
      createdAt: { type: 'string', format: 'date-time' },
      // A column that may be NULL (V7__project_summary.sql).
      summary: {
        anyOf: [{ type: 'string' }, { type: 'null' }],
        description: 'Filled in the background shortly after the project is created (a job). Null until then.',
      },
    },
    required: ['id', 'ownerId', 'name', 'createdAt', 'summary'],
    additionalProperties: false,
  });
  assert.ok(doc.components.schemas.StoredFile, 'the fixed schemas are kept');
});

test('the generated schemas are valid and match what the functions return', async () => {
  const doc = await document();
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats(ajv);
  ajv.addSchema(doc, 'openapi');
  const resultSchema = (name: string) =>
    ajv.getSchema(`openapi#/paths/~1rpc~1${name}/post/responses/200/content/application~1json/schema`)!;

  // A real user and real results, checked against the document.
  const signup = await fetch(url(dev, '/auth/signup'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `user-${randomUUID()}@example.com`, password: 'correct-horse-battery' }),
  });
  const { token } = (await signup.json()) as { token: string };
  const call = async (name: string, args: object) => {
    const response = await fetch(url(dev, `/rpc/${name}`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(args),
    });
    assert.equal(response.status, 200);
    return response.json();
  };

  for (const [name, args] of [
    ['hello', {}],
    ['create_project', { projectName: 'documented' }],
    ['list_my_projects', {}],
    ['delete_project', { projectId: randomUUID() }],
    ['numbered', {}],
    ['numbers', {}],
    ['hinted', {}],
    ['tagged', {}],
    ['settings', {}],
    ['mood_of', { m: 'sad' }],
    ['spec_names', { someArg: 1 }],
  ] as const) {
    const check = resultSchema(name);
    const value = await call(name, args);
    assert.ok(check(value), `${name}: ${ajv.errorsText(check.errors)}`);
  }
});

test("the project's own spec is merged: its paths, schemas, responses and tags", async () => {
  const doc = await document();
  assert.ok(doc.paths['/custom/project-stats'].get);
  assert.ok(doc.paths['/custom/projects/{id}'].get);
  assert.ok(doc.components.schemas.ProjectStats);
  assert.ok(doc.components.responses.ProjectNotFound);
  assert.ok(doc.components.responses.Unauthorized); // the framework's, still there
  assert.equal(doc.tags.at(-1).name, 'custom');
  // A valid OpenAPI 3.2 document for its JSON Schemas: every $ref resolves.
  const ajv = new Ajv2020({ strict: false });
  addFormats(ajv);
  ajv.addSchema(doc, 'doc');
  assert.ok(ajv.getSchema('doc#/components/schemas/ProjectStats'));
});

test('a project spec that breaks a rule stops the backend from starting', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'unobase-api-'));
  try {
    writeFileSync(join(folder, 'openapi.yaml'), ['paths:', '  /auth/me: { get: { responses: {} } }', ''].join('\n'));
    await assert.rejects(
      start({
        env: { ...db.env(), UB_DEV_MODE: 'false', 'openapi.file': join(folder, 'openapi.yaml') },
        handleSignals: false,
      }),
      /invalid project spec[\s\S]*path "\/auth\/me" is the framework's/,
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("unobase types: the same file in each --out (folders made); every table, view, type and enum of the project's schemas, none of the framework's", () => {
  const folder = mkdtempSync(join(tmpdir(), 'unobase-api-'));
  try {
    const out = join(folder, 'frontend', 'src', 'app', 'types.ts');
    const backend = join(folder, 'backend', 'src', 'types.ts');
    const script = fileURLToPath(new URL('../src/cli/types.ts', import.meta.url));
    // Its settings as a backend's: a config.yaml (unobase types writes one), by key, nested as in unobase.yaml.
    const settings: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(db.env())) {
      if (CODE_KEYS.includes(key)) continue;
      const parts = key.split('.');
      let node = settings;
      for (const part of parts.slice(0, -1)) node = (node[part] ??= {}) as Record<string, unknown>;
      node[parts.at(-1)!] = value;
    }
    const config = join(folder, 'config.yaml');
    writeFileSync(config, stringify(settings));
    const result = spawnSync(
      process.execPath,
      [script, '--config', config, '--out', out, '--out', backend, '--name', 'Functions', '--spec', DEMO_SPEC],
      { encoding: 'utf8' },
    );
    assert.equal(result.status, 0, result.stderr);
    const source = readFileSync(out, 'utf8');
    assert.equal(readFileSync(backend, 'utf8'), source, 'the same file in each');
    assert.match(source, /export interface Functions \{/);
    // Singular names: projects is Project.
    assert.match(source, /export interface Project \{\n  id: string;/);
    // As core's pool and the client give them (docs/database/types.md): a timestamptz is a Temporal.Instant.
    assert.match(source, /export interface Project \{[^}]*\n  createdAt: Temporal\.Instant;/);
    // Its row, for the backend's own queries: the columns by their SQL names.
    assert.match(source, /export interface ProjectRow \{[^}]*\n  owner_id: string;[^}]*\n  created_at: Temporal\.Instant;/);
    // A composite column is JSON in the API, PostgreSQL's text in a row (as core's pool gives it: the next test).
    assert.match(
      source,
      /export interface SpecHolder \{\n  mainName: SpecName \| null;\n  allNames: SpecName\[\] \| null;\n  keptAsIs: number \| null;\n\}/,
    );
    assert.match(
      source,
      /export interface SpecHolderRow \{\n  main_name: string \| null;\n  all_names: string\[\] \| null;\n  keptAsIs: number \| null;\n\}/,
    );
    // The demo's table profiles and its type profile, what its functions return: Profile is the type's JSON (with the
    // picture's path, which the table hasn't), ProfileRow the table's row. A composite type has no row.
    assert.match(source, /export interface Profile \{[^}]*\n  avatarPath: string \| null;/);
    assert.match(source, /export interface ProfileRow \{\n  user_id: string;[^}]*\n\}/);
    assert.doesNotMatch(source, /avatar_path|HintedRow|SpecNameRow/);
    assert.match(source, /export interface Hinted \{/);
    assert.match(source, /export type SpecMood = 'happy' \| 'sad';/);
    // Not the framework's (ub_ schemas), nor Flyway's history table.
    assert.doesNotMatch(source, /interface (User|Session|StoredFile|Job)\b/);
    assert.doesNotMatch(source, /FlywaySchemaHistory|flyway/i);
    // A partitioned table: one interface, its partitions none.
    assert.match(
      source,
      /export interface SpecEvent \{\n  at: Temporal\.PlainDate;\n  amount: string;\n  big: number \| null;\n  local: Temporal\.PlainDateTime \| null;\n  clock: Temporal\.PlainTime \| null;\n  span: Temporal\.Duration \| null;\n\}/,
    );
    assert.doesNotMatch(source, /SpecEvent2026/);
    // A view: no column is NOT NULL in PostgreSQL; @not-null on the view says which are.
    assert.match(source, /\/\*\* Totals\. \*\/\nexport interface SpecTotal \{\n  at: Temporal\.PlainDate;\n  amount: string \| null;\n\}/);
    // The values map: the client reads list_my_projects' dates as Temporal values.
    assert.match(source, /export const values = \{\n  functions: \{\n[^]*\n    list_my_projects: \[\{ createdAt: 'instant' \}\],\n/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a row's composite columns, as core's pool gives them: text, as the Row types say", async () => {
  await db.owner`INSERT INTO protected.spec_holders
    SELECT v, ARRAY[v], 1 FROM (SELECT ROW(NULL, 2, 3, 4, 5, 6, NULL)::protected.spec_names AS v) s`;
  await db.owner`GRANT SELECT ON protected.spec_holders TO PUBLIC`;
  const pool = createDb(loadConfig(db.env()).db);
  try {
    const [holder] = await pool.sql`SELECT * FROM protected.spec_holders`;
    assert.deepEqual({ ...holder }, { main_name: '(,2,3,4,5,6,)', all_names: ['(,2,3,4,5,6,)'], keptAsIs: 1 });
  } finally {
    await pool.close();
  }
});

test("x-columns and x-composite are for unobase types: not in the public document", async () => {
  assert.doesNotMatch(JSON.stringify(await document()), /x-columns|x-composite/);
});
