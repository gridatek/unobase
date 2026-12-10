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
  assert.equal(doc.openapi, '3.1.1');
  assert.ok(doc.paths['/auth/login'], 'fixed spec');
  const functions = Object.keys(doc.paths).filter((p) => p.startsWith('/rpc/') && p !== '/rpc/{function}');
  assert.deepEqual(functions.sort(), [
    '/rpc/admin_overview',
    '/rpc/broken',
    '/rpc/create_project',
    '/rpc/delete_project',
    '/rpc/hello',
    '/rpc/hinted',
    '/rpc/list_my_projects',
    '/rpc/my_profile',
    '/rpc/numbered',
    '/rpc/numbers',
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
  // Still a valid OpenAPI 3.1 document for its JSON Schemas: every $ref resolves.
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

test('unobase api-types writes its file, making a folder that is not there yet (the frontend not made yet)', () => {
  const folder = mkdtempSync(join(tmpdir(), 'unobase-api-'));
  try {
    const out = join(folder, 'frontend', 'src', 'app', 'api-types.ts');
    const script = fileURLToPath(new URL('../src/cli/api-types.ts', import.meta.url));
    // Its settings as a backend's: a config.yaml (unobase api-types writes one), by key, nested as in unobase.yaml.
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
      [script, '--config', config, '--out', out, '--name', 'Functions', '--spec', DEMO_SPEC],
      { encoding: 'utf8' },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(readFileSync(out, 'utf8'), /export (interface|type) Functions/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
