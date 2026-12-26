/**
 * GET /api/openapi.json and GET /api/docs (docs/database/openapi.md): served in dev mode only, with the demo project's functions
 * generated from PostgreSQL (framework/packages/openapi/spec/openapi-functions.sql). Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import ajv2020 from 'ajv/dist/2020.js';
import ajvFormats from 'ajv-formats';

import { auth } from '@unobase/auth';
import { CODE_KEYS } from '@unobase/core/settings';
import { rpc } from '@unobase/rpc';
import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';
import { createAuthEndpoint } from 'better-auth/api';
import { magicLink } from 'better-auth/plugins';
import { stringify } from 'yaml';
import { z } from 'zod';

import { FakeOidcProvider } from '../../auth/test/fake-oidc.ts';
import { openapi } from '../src/index.ts';
import { fixedSpec } from '../src/routes.ts';

let db: Database;
/** A logged-in user's: the functions need a login. */
let token: string;
let dev: RunningServer;
let prod: RunningServer;

/** The demo's own spec (docs/database/openapi.md, "Custom endpoints"). */
const DEMO_SPEC = fileURLToPath(new URL('../../../../projects/demo/backend/openapi.yaml', import.meta.url));

before(async () => {
  db = await startDatabase();
  // RETURNS TABLE: several columns (rows), and one column (values, as SETOF integer). OUT arguments: not exposed.
  await db.owner`CREATE FUNCTION fn.numbered(n integer DEFAULT 2) RETURNS TABLE (num integer, label text)
    LANGUAGE sql AS $$ SELECT g, 'n' || g FROM generate_series(1, n) AS g $$`;
  // Another app's Flyway history, in its own schema: not for unobase types.
  await db.owner.unsafe('CREATE SCHEMA other_app; CREATE TABLE other_app.flyway_schema_history (installed_rank int)');
  await db.owner`CREATE FUNCTION fn.numbers() RETURNS TABLE (num integer)
    LANGUAGE sql AS $$ SELECT generate_series(1, 2) $$`;
  await db.owner`CREATE FUNCTION fn.with_out(OUT a integer, OUT b integer) LANGUAGE sql AS $$ SELECT 1, 2 $$`;
  // Hints in comments (docs/database/openapi.md): @not-null and @schema, on a composite type, its columns, and functions.
  await db.owner`CREATE TYPE public.hinted AS (id uuid, label text, tags jsonb, note text)`;
  await db.owner`COMMENT ON TYPE public.hinted IS E'A hinted row.\\n@not-null id, label, tags'`;
  await db.owner`COMMENT ON COLUMN public.hinted.tags IS E'Its tags.\\n@schema {"type": "array", "items": {"type": "string"}}'`;
  await db.owner`CREATE FUNCTION fn.hinted() RETURNS public.hinted LANGUAGE sql
    AS $$ SELECT ROW(gen_random_uuid(), 'a', '["x"]', NULL)::public.hinted $$`;
  await db.owner`CREATE FUNCTION fn.tagged() RETURNS TABLE (name text, tags jsonb, note text) LANGUAGE sql
    AS $$ SELECT 'b', CAST('["y"]' AS jsonb), NULL $$`;
  await db.owner`COMMENT ON FUNCTION fn.tagged() IS
    E'Tagged rows.\\n@not-null name, tags\\n@schema tags {"type": "array", "items": {"type": "string"}}'`;
  await db.owner`CREATE FUNCTION fn.settings() RETURNS jsonb LANGUAGE sql
    AS $$ SELECT CAST('{"theme": "dark"}' AS jsonb) $$`;
  const settings = '{"type": "object", "properties": {"theme": {"type": "string"}}, "required": ["theme"]}';
  await db.owner.unsafe(
    `COMMENT ON FUNCTION fn.settings() IS E'The settings.\\n\\nOne object.\\n@schema ${settings}'`,
  );
  // One row, or none; @not-null has no part in it.
  await db.owner.unsafe(`
    CREATE FUNCTION fn.find_hinted(label text) RETURNS public.hinted STABLE LANGUAGE sql
      AS $$ SELECT ROW(gen_random_uuid(), 'a', '["x"]', NULL)::public.hinted WHERE find_hinted.label = 'a' $$;
    COMMENT ON FUNCTION fn.find_hinted(text) IS E'The one with this label.\\n@nullable\\n@public';`);
  await db.owner`CREATE FUNCTION fn.broken() RETURNS jsonb LANGUAGE sql AS $$ SELECT CAST('1' AS jsonb) $$`;
  await db.owner`COMMENT ON FUNCTION fn.broken() IS E'Broken.\\n@schema {not json'`;
  // Methods (@method): GET with its arguments in the query string, PUT, DELETE and QUERY with a body.
  await db.owner.unsafe(`
    CREATE FUNCTION fn.read_tags(n integer, tags text[] DEFAULT '{}') RETURNS integer STABLE LANGUAGE sql AS $$ SELECT n $$;
    COMMENT ON FUNCTION fn.read_tags(integer, text[]) IS E'Reads tags.\\n@method get, post\\n@public\\n@max-body-size-kb 3';
    CREATE FUNCTION fn.change_it(id integer) RETURNS integer LANGUAGE sql AS $$ SELECT id $$;
    COMMENT ON FUNCTION fn.change_it(integer) IS E'Changes it.\\n@method put, delete\\n@max-body-size-kb 2048';
    CREATE FUNCTION fn.search_it(filter jsonb) RETURNS jsonb STABLE LANGUAGE sql AS $$ SELECT filter $$;
    COMMENT ON FUNCTION fn.search_it(jsonb) IS E'@method query, post';`);
  // An enum: one named schema, referred to by the arguments and results that use it.
  await db.owner.unsafe(`
    CREATE TYPE public.spec_mood AS ENUM ('happy', 'sad');
    COMMENT ON TYPE public.spec_mood IS E'How it feels.\\n@not-null';
    CREATE FUNCTION fn.mood_of(m public.spec_mood) RETURNS public.spec_mood STABLE LANGUAGE sql AS $$ SELECT m $$;
    CREATE TYPE public.spec_nothing AS ENUM ();
    CREATE FUNCTION fn.nothing_of() RETURNS public.spec_nothing STABLE LANGUAGE sql AS $$ SELECT NULL::public.spec_nothing $$;`);
  // An argument whose default is NULL, a domain over a domain, a comment with Windows' line ends.
  await db.owner.unsafe(`
    CREATE DOMAIN public.spec_count AS integer CHECK (value >= 0);
    CREATE DOMAIN public.spec_stock AS public.spec_count;
    CREATE FUNCTION fn.set_due(id integer, due date DEFAULT NULL, stock public.spec_stock DEFAULT 1, label text DEFAULT 'NULL')
      RETURNS public.spec_stock STABLE LANGUAGE sql AS $$ SELECT stock $$;
    COMMENT ON FUNCTION fn.set_due IS E'Sets it.\\r\\n@method post, get\\r\\n@public\\r\\n';
    CREATE FUNCTION fn.windows(meta jsonb DEFAULT NULL) RETURNS TABLE (a integer, b jsonb) STABLE LANGUAGE sql AS $$ SELECT 1, '{}'::jsonb $$;
    COMMENT ON FUNCTION fn.windows IS E'Reads.\\r\\nTwo lines.\\r\\n@not-null a, b\\r\\n@schema b {"type": "object"}\\r\\n@public';`);
  // numeric, in a function (the public document) and a partitioned table (unobase types: one interface, not one a partition).
  await db.owner.unsafe(`
    CREATE FUNCTION fn.price_of(n bigint) RETURNS numeric STABLE LANGUAGE sql AS $$ SELECT n * 1.5 $$;
    CREATE TABLE public.spec_events (at date NOT NULL, amount numeric NOT NULL, big bigint, local timestamp,
      clock time, span interval) PARTITION BY RANGE (at);
    CREATE TABLE public.spec_events_2026 PARTITION OF public.spec_events FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');
    CREATE VIEW public.spec_totals AS SELECT at, amount FROM public.spec_events;
    COMMENT ON VIEW public.spec_totals IS E'Totals.\\n@not-null at';`);
  dev = await start({ env: { ...db.env(), UB_DEV_MODE: 'true', 'openapi.file': DEMO_SPEC } });
  prod = await start({ env: { ...db.env(), UB_DEV_MODE: 'false' } });
  const signup = await fetch(url(dev, '/api/auth/sign-up/email'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `user-${randomUUID()}@example.com`, password: 'correct-horse-battery', name: '' }),
  });
  token = signup.headers.get('set-auth-token')!;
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

async function document(server = dev): Promise<any> {
  const response = await fetch(url(server, '/api/openapi.json'));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /^application\/json/);
  return response.json();
}

test('dev mode off: no document and no Swagger UI (404, logged in or not)', async () => {
  for (const path of ['/api/openapi.json', '/api/docs']) {
    const response = await fetch(url(prod, path));
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: 'not_found', message: 'Not found' });
  }
});

test('dev mode: Swagger UI loads the document', async () => {
  const response = await fetch(url(dev, '/api/docs'));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /^text\/html/);
  const html = await response.text();
  assert.match(html, /swagger-ui-dist@[\d.]+\/swagger-ui-bundle\.js/);
  assert.match(html, /url: '\/api\/openapi\.json'/);
});

test('the fixed spec plus one path per exposed function, and nothing else', async () => {
  const doc = await document();
  assert.equal(doc.openapi, '3.2.0');
  assert.ok(doc.paths['/api/auth/sign-in/email'], 'fixed spec');
  const functions = Object.keys(doc.paths).filter((p) => p.startsWith('/api/rpc/') && p !== '/api/rpc/{function}');
  assert.deepEqual(functions.sort(), [
    '/api/rpc/admin_overview',
    '/api/rpc/broken',
    '/api/rpc/change_it',
    '/api/rpc/create_project',
    '/api/rpc/delete_project',
    '/api/rpc/find_hinted',
    '/api/rpc/hello',
    '/api/rpc/hinted',
    '/api/rpc/list_my_projects',
    '/api/rpc/mood_of',
    '/api/rpc/my_profile',
    '/api/rpc/nothing_of',
    '/api/rpc/numbered',
    '/api/rpc/numbers',
    '/api/rpc/price_of',
    '/api/rpc/read_tags',
    '/api/rpc/search_it',
    '/api/rpc/set_avatar',
    '/api/rpc/set_due',
    '/api/rpc/settings',
    '/api/rpc/tagged',
    '/api/rpc/windows',
  ]);
});

/** The framework's paths in a document, without the functions'; and its tags. */
const framework = (doc: any) => ({
  paths: Object.keys(doc.paths).filter((path) => path in fixedSpec().paths!),
  tags: doc.tags.map((tag: { name: string }) => tag.name).filter((name: string) => fixedSpec().tags!.some((tag: any) => tag.name === name)),
});

test('every feature on: the whole fixed spec, but what is for external mode', async () => {
  const { paths, tags } = framework(await document());
  assert.deepEqual(paths, Object.keys(fixedSpec().paths!).filter((path) => path !== '/api/auth/backchannel-logout'));
  assert.deepEqual(tags, fixedSpec().tags!.map((tag: any) => tag.name));
});

test("a feature that isn't on: none of its endpoints, nor its section", async () => {
  const server = await start({ env: { ...db.env(), UB_DEV_MODE: 'true', 'openapi.file': DEMO_SPEC }, features: [auth(), rpc(), openapi()] });
  try {
    const doc = await document(server);
    const { paths, tags } = framework(doc);
    assert.deepEqual([...new Set(paths.map((path) => path.split('/').slice(0, 3).join('/')))], [
      '/api/health',
      '/api/auth',
      '/api/rpc',
      '/api/openapi.json',
      '/api/docs',
    ]);
    assert.deepEqual(tags, ['health', 'auth', 'rpc', 'functions', 'docs']);
    assert.ok(doc.paths['/api/project-stats'], "the project's own");
  } finally {
    await server.close();
  }
});

test('external mode: only the auth endpoints it has', async () => {
  const provider = new FakeOidcProvider();
  await provider.start();
  const external = {
    'auth.mode': 'external',
    'auth.external.issuer': provider.issuer,
    'auth.external.audience': 'demo-api',
    'auth.external.client-id': 'demo-web',
    'auth.external.scope': 'openid email',
  };
  let server: RunningServer | undefined;
  try {
    server = await start({ env: { ...db.env(), ...external, UB_DEV_MODE: 'true' } });
    assert.deepEqual(
      Object.keys((await document(server)).paths).filter((path) => path.startsWith('/api/auth/')),
      ['/api/auth/get-session', '/api/auth/config', '/api/auth/backchannel-logout'],
    );
  } finally {
    await server?.close();
    await provider.stop();
  }
});

describe("Better Auth's endpoints, as it describes them", () => {
  /** A plugin of the project's own. */
  const house = {
    id: 'house',
    endpoints: {
      paint: createAuthEndpoint('/house/:name', { method: 'PUT', body: z.object({ color: z.string() }) }, async (ctx) =>
        ctx.json({ painted: ctx.params.name }),
      ),
    },
  };
  let server: RunningServer;
  let doc: any;

  before(async () => {
    server = await start({
      env: { ...db.env(), UB_DEV_MODE: 'true', 'openapi.file': DEMO_SPEC },
      features: [auth({ plugins: [magicLink({ sendMagicLink: () => {} }), house] }), rpc(), openapi()],
    });
    doc = await document(server);
  });
  after(async () => {
    await server?.close();
  });

  test("a plugin's, the project's own included, in a section of its own after auth", () => {
    assert.deepEqual(doc.paths['/api/auth/sign-in/magic-link'].post.tags, ['auth: magic-link']);
    const { put } = doc.paths['/api/auth/house/{name}'];
    assert.deepEqual(put.tags, ['auth: house']);
    assert.deepEqual(put.parameters.map((parameter: any) => parameter.name), ['name']);
    assert.deepEqual(put.requestBody.content['application/json'].schema.required, ['color']);
    const tags = doc.tags.map((tag: { name: string }) => tag.name);
    assert.equal(tags[tags.indexOf('auth: magic-link') - 1], 'auth: one-time-token', tags.join(', '));
    assert.ok(tags.indexOf('auth') < tags.indexOf('auth: one-time-token') && tags.indexOf('auth: house') < tags.indexOf('rpc'));
  });

  test('its own are with ours, which stay as the fixed spec has them', () => {
    assert.deepEqual(doc.paths['/api/auth/change-password'].post.tags, ['auth']);
    for (const path of ['/api/auth/sign-in/email', '/api/auth/get-session']) assert.deepEqual(doc.paths[path], fixedSpec().paths![path]);
  });

  test("the users' admin is there with the admin feature only", async () => {
    assert.equal(doc.paths['/api/auth/admin/list-users'], undefined);
    assert.ok((await document()).paths['/api/auth/admin/list-users']);
  });

  test('each one is served', async () => {
    const missing: string[] = [];
    for (const [path, item] of Object.entries<any>(doc.paths)) {
      if (!path.startsWith('/api/auth/')) continue;
      for (const method of Object.keys(item)) {
        const response = await fetch(url(server, path.replaceAll(/\{\w+\}/g, 'x')), {
          method: method.toUpperCase(),
          redirect: 'manual',
          ...(method !== 'get' && { headers: { 'Content-Type': 'application/json' }, body: '{}' }),
        });
        // Its router's own 404 says nothing; an endpoint's says what wasn't found.
        if (response.status === 404 && (await response.text()) === '') missing.push(`${method} ${path}`);
      }
    }
    assert.deepEqual(missing, []);
  });

  test('the document stays whole: known references and logins, and no operationId twice', () => {
    const text = JSON.stringify(doc);
    for (const [, kind, name] of text.matchAll(/"#\/components\/(\w+)\/([^"]+)"/g)) assert.ok(doc.components[kind!]?.[name!], `${kind} ${name}`);
    assert.deepEqual(doc.components.schemas.User, fixedSpec().components!['schemas']!['User']);
    assert.ok(doc.components.schemas['auth.User'].properties.emailVerified, "Better Auth's");
    const operations = Object.values<any>(doc.paths).flatMap((item) => Object.values<any>(item));
    const logins = operations.flatMap(({ security = [] }) => security.flatMap(Object.keys));
    assert.deepEqual([...new Set(logins)].filter((login) => !doc.components.securitySchemes[login]), []);
    const ids = operations.map(({ operationId }) => operationId).filter(Boolean);
    assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), []);
  });
});

test('hints in comments: @not-null and @schema, removed from the descriptions', async () => {
  const doc = await document();
  const operation = (name: string) => doc.paths[`/api/rpc/${name}`].post;
  const result = (name: string) => operation(name).responses['200'].content['application/json'].schema;
  const nullable = (schema: object) => ({ anyOf: [schema, { type: 'null' }] });
  const tags = { type: 'array', items: { type: 'string' } };

  // A composite type: @not-null on the type, @schema on a jsonb field.
  assert.deepEqual(doc.components.schemas['public.hinted'], {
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
  // @nullable: for unobase types, and for who copies the description (a function moved to code). Every function may
  // answer null for the document.
  assert.equal(operation('find_hinted').description, 'The one with this label.');
  assert.deepEqual(result('find_hinted'), nullable({ $ref: '#/components/schemas/public.hinted' }));
  assert.equal(operation('find_hinted')['x-nullable'], true);
  assert.equal(operation('hinted')['x-nullable'], undefined);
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
  const result = (name: string) => doc.paths[`/api/rpc/${name}`].post.responses['200'].content['application/json'].schema;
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
    Object.keys(doc.paths['/api/rpc/numbered'].post.requestBody.content['application/json'].schema.properties),
    ['n'],
  );
  assert.deepEqual(result('numbers'), { type: 'array', items: nullable({ type: 'integer' }) });

  const call = async (name: string, args: object) =>
    (
      await fetch(url(dev, `/api/rpc/${name}`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(args),
      })
    ).json();
  assert.deepEqual(await call('numbered', { n: 3 }), [
    { num: 1, label: 'n1' },
    { num: 2, label: 'n2' },
    { num: 3, label: 'n3' },
  ]);
  assert.deepEqual(await call('numbers', {}), [1, 2]);
  assert.equal((await fetch(url(dev, '/api/rpc/with_out'), { method: 'POST' })).status, 404);
});

test("methods (@method): an operation for each, the first the function's operationId; GET's arguments in the query", async () => {
  const doc = await document();
  const read = doc.paths['/api/rpc/read_tags'];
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
  const change = doc.paths['/api/rpc/change_it'];
  assert.deepEqual(Object.keys(change).sort(), ['delete', 'put']);
  assert.equal(change.put.operationId, 'change_it');
  assert.equal(change.delete.operationId, 'change_it.delete');
  assert.ok(change.delete.requestBody, 'DELETE takes its arguments from its body');
  // QUERY: an operation of OpenAPI 3.2, its arguments in the body; the main one, so the function's operationId.
  const search = doc.paths['/api/rpc/search_it'];
  assert.deepEqual(Object.keys(search).sort(), ['post', 'query']);
  assert.equal(search.query.operationId, 'search_it');
  assert.ok(search.query.requestBody, 'QUERY takes its arguments from its body');
});

test('a function needs a login, with @public none: its security, and the hint not in its description', async () => {
  const doc = await document();
  const login = [{ session: [] }, { bearer: [] }];
  for (const name of ['create_project', 'tagged']) assert.deepEqual(doc.paths[`/api/rpc/${name}`].post.security, login, name);
  const { get, post } = doc.paths['/api/rpc/read_tags'];
  assert.deepEqual([get.security, post.security], [[{}, ...login], [{}, ...login]]);
  assert.equal(get.description, 'Reads tags.');
  // Both: a token may be refused.
  for (const operation of [get, doc.paths['/api/rpc/create_project'].post]) {
    assert.deepEqual(operation.responses['401'], { $ref: '#/components/responses/Unauthorized' });
  }
});

test('an enum: a named schema, with its values in order and its comment, referred to where it is used', async () => {
  const doc = await document();
  assert.deepEqual(doc.components.schemas['public.spec_mood'], {
    type: 'string',
    enum: ['happy', 'sad'],
    description: 'How it feels.',
  });
  const ref = { $ref: '#/components/schemas/public.spec_mood' };
  const op = doc.paths['/api/rpc/mood_of'].post;
  assert.deepEqual(op.requestBody.content['application/json'].schema.properties.m, ref);
  assert.deepEqual(op.responses['200'].content['application/json'].schema, { anyOf: [ref, { type: 'null' }] });
  // Its description without the hint lines, as a table's; no values: an empty enum, nothing matches.
  assert.deepEqual(doc.components.schemas['public.spec_nothing'], { type: 'string', enum: [] });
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
  const price = doc.paths['/api/rpc/price_of'].post.responses['200'].content['application/json'].schema;
  assert.match(JSON.stringify(price), /"type":"number"/);
  assert.doesNotMatch(JSON.stringify(price), /format/);
});

test('arguments: types, defaults and comments from PostgreSQL', async () => {
  const doc = await document();

  const hello = doc.paths['/api/rpc/hello'].post;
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

  const remove = doc.paths['/api/rpc/delete_project'].post;
  assert.equal(remove.summary, 'Deletes one of my projects.');
  assert.equal(
    remove.description,
    'Deletes one of my projects.\nReturns false if there is no such project, or it belongs to someone else.',
  );
  assert.equal(remove.requestBody.required, true);
  assert.deepEqual(remove.requestBody.content['application/json'].schema, {
    type: 'object',
    properties: { project_id: { type: 'string', format: 'uuid' } },
    required: ['project_id'],
    additionalProperties: false,
  });
  assert.deepEqual(remove.responses['400'], { $ref: '#/components/responses/FunctionBadRequest' });
  assert.deepEqual(remove.responses['403'], { $ref: '#/components/responses/Forbidden' });
  assert.deepEqual(remove.responses['404'], { $ref: '#/components/responses/FunctionNotFound' });
  assert.deepEqual(remove.responses['409'], { $ref: '#/components/responses/FunctionConflict' });
  assert.deepEqual(remove.responses['413'], { $ref: '#/components/responses/PayloadTooLarge' });
  assert.deepEqual(remove.responses['504'], { $ref: '#/components/responses/FunctionTimeout' });
  assert.ok(doc.components.responses.FunctionTimeout);
  assert.ok(doc.components.responses.PayloadTooLarge);
  // Its own limit (@max-body-size-kb), as openapi.yaml writes it; not in its description.
  const change = doc.paths['/api/rpc/change_it'].put;
  assert.deepEqual([change['x-max-body-size-kb'], change.description], [2048, 'Changes it.']);
  const { get, post } = doc.paths['/api/rpc/read_tags'];
  assert.deepEqual([post['x-max-body-size-kb'], 'x-max-body-size-kb' in get, 'x-max-body-size-kb' in remove], [3, false, false]);
  assert.ok(doc.components.responses.FunctionNotFound && doc.components.responses.FunctionConflict);
});

test('an argument that may be null: its default is NULL', async () => {
  const doc = await document();
  const { post, get } = doc.paths['/api/rpc/set_due'];
  const properties = {
    id: { type: 'integer' },
    due: { anyOf: [{ type: 'string', format: 'date' }, { type: 'null' }] },
    stock: { type: 'integer' },
    label: { type: 'string' },
  };
  assert.deepEqual(post.requestBody.content['application/json'].schema.properties, properties);
  // Any JSON: null is one.
  assert.deepEqual(doc.paths['/api/rpc/windows'].post.requestBody.content['application/json'].schema.properties, { meta: {} });
  // A query string has no null: it is left out.
  assert.deepEqual(get.parameters.map((p: any) => [p.name, p.schema]), Object.entries({ ...properties, due: { type: 'string', format: 'date' } }));
});

test("hints in a comment with Windows' line ends: applied, and not in the description", async () => {
  const doc = await document();
  const { post } = doc.paths['/api/rpc/windows'];
  assert.deepEqual([post.summary, post.description], ['Reads.', 'Reads.\nTwo lines.']);
  assert.deepEqual(post.responses['200'].content['application/json'].schema.items.properties, { a: { type: 'integer' }, b: { type: 'object' } });
  assert.equal(doc.paths['/api/rpc/set_due'].post.description, 'Sets it.');
});

test('results: a value, a row, a set of rows; rows are shared schemas', async () => {
  const doc = await document();
  const result = (name: string) => doc.paths[`/api/rpc/${name}`].post.responses['200'].content['application/json'].schema;
  const projectRef = { $ref: '#/components/schemas/public.projects' };

  // hello is answered by code in the demo (docs/contributing/architecture.md, "Moving an RPC function to code"): its path is the
  // project spec's, which replaces the generated one (a SQL function could return null; the code never does).
  assert.deepEqual(result('hello'), { type: 'string' });
  assert.deepEqual(result('delete_project'), { anyOf: [{ type: 'boolean' }, { type: 'null' }] });
  assert.deepEqual(result('create_project'), { anyOf: [projectRef, { type: 'null' }] });
  assert.deepEqual(result('list_my_projects'), { type: 'array', items: projectRef });

  assert.deepEqual(doc.components.schemas['public.projects'], {
    type: 'object',
    description: 'A project, owned by one user.',
    properties: {
      id: { type: 'string', format: 'uuid' },
      owner_id: { type: 'string', format: 'uuid', description: 'The user who created the project.' },
      name: { type: 'string', description: 'From 1 to 200 characters.' },
      created_at: { type: 'string', format: 'date-time' },
      // A column that may be NULL (V7__project_summary.sql).
      summary: {
        anyOf: [{ type: 'string' }, { type: 'null' }],
        description: 'Filled in the background shortly after the project is created (a job). Null until then.',
      },
    },
    required: ['id', 'owner_id', 'name', 'created_at', 'summary'],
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
    ajv.getSchema(`openapi#/paths/~1api~1rpc~1${name}/post/responses/200/content/application~1json/schema`)!;

  // A real user and real results, checked against the document.
  const call = async (name: string, args: object) => {
    const response = await fetch(url(dev, `/api/rpc/${name}`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(args),
    });
    assert.equal(response.status, 200);
    return response.json();
  };

  for (const [name, args] of [
    ['hello', {}],
    ['create_project', { project_name: 'documented' }],
    ['list_my_projects', {}],
    ['delete_project', { project_id: randomUUID() }],
    ['numbered', {}],
    ['numbers', {}],
    ['hinted', {}],
    ['tagged', {}],
    ['settings', {}],
    ['mood_of', { m: 'sad' }],
  ] as const) {
    const check = resultSchema(name);
    const value = await call(name, args);
    assert.ok(check(value), `${name}: ${ajv.errorsText(check.errors)}`);
  }
});

test("the project's own spec is merged: its paths, schemas, responses and tags", async () => {
  const doc = await document();
  assert.ok(doc.paths['/api/project-stats'].get);
  assert.ok(doc.paths['/api/projects/{id}'].get);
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
    writeFileSync(join(folder, 'openapi.yaml'), ['paths:', '  /api/auth/get-session: { get: { responses: {} } }', ''].join('\n'));
    await assert.rejects(
      start({
        env: { ...db.env(), UB_DEV_MODE: 'false', 'openapi.file': join(folder, 'openapi.yaml') },
      }),
      /invalid project spec[\s\S]*path "\/api\/auth\/get-session" is the framework's/,
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

/** Runs unobase types' script as the command does, its settings in a config.yaml: by key, nested as in unobase.yaml. */
function runTypes(folder: string, args: string[], changed: Record<string, string> = {}) {
  const settings: Record<string, unknown> = {};
  for (const [key, value] of Object.entries({ ...db.env(), ...changed })) {
    if (CODE_KEYS.includes(key)) continue;
    const parts = key.split('.');
    let node = settings;
    for (const part of parts.slice(0, -1)) node = (node[part] ??= {}) as Record<string, unknown>;
    node[parts.at(-1)!] = value;
  }
  const config = join(folder, 'config.yaml');
  writeFileSync(config, stringify(settings));
  const script = fileURLToPath(new URL('../src/cli/types.ts', import.meta.url));
  return spawnSync(process.execPath, [script, '--config', config, '--name', 'Functions', ...args], { encoding: 'utf8' });
}

test('unobase types that can\'t: why, in a few lines, and no file', () => {
  const folder = mkdtempSync(join(tmpdir(), 'unobase-api-'));
  try {
    const out = join(folder, 'types.ts');
    const refused = (args: string[], changed: Record<string, string>, message: RegExp) => {
      const { status, stderr } = runTypes(folder, ['--out', out, ...args], changed);
      assert.equal(status, 1);
      assert.match(stderr, message);
      assert.doesNotMatch(stderr, /\n\s+at |node:internal/, stderr);
      assert.equal(existsSync(out), false);
    };
    refused([], { 'db.port': '1' }, /^The local database, at \S+:1: nothing answers there\. unobase up starts and migrates it\n$/);
    refused([], { 'db.app-password': 'other' }, /^The local database, at \S+:\d+: password authentication failed for user "[^"]+"\. unobase up starts and migrates it\n$/);
    refused([], { 'db.port': 'none' }, /^Unobase: invalid configuration:\n  - .*db\.port.*\n$/);
    const spec = join(folder, 'openapi.yaml');
    writeFileSync(spec, 'openapi: 3.1.0\npaths: {}\n');
    refused(['--endpoints', 'Endpoints', '--spec', spec], {}, /^Unobase: invalid project spec .*openapi\.yaml:\n  - unknown key "openapi" \(allowed: paths, components, tags\)\n$/);
    refused(['--rename', 'public.nothing=Nothing'], {}, /\ntypes\.names: public\.nothing is no table, view, composite type or enum of the project's schemas\n$/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("unobase types: the same file in each --out (folders made); every table, view, type and enum of the project's schemas, none of the framework's", () => {
  const folder = mkdtempSync(join(tmpdir(), 'unobase-api-'));
  try {
    const out = join(folder, 'frontend', 'src', 'app', 'types.ts');
    const backend = join(folder, 'backend', 'src', 'types.ts');
    const result = runTypes(folder, ['--out', out, '--out', backend, '--spec', DEMO_SPEC, '--rename', 'public.hinted=HintedThing']);
    assert.equal(result.status, 0, result.stderr);
    const source = readFileSync(out, 'utf8');
    assert.equal(readFileSync(backend, 'utf8'), source, 'the same file in each');
    assert.match(source, /export interface Functions \{/);
    // A table's name, singular, and Row.
    assert.match(source, /export interface ProjectRow \{\n  id: string;/);
    // As core's pool and the client give them (docs/database/types.md): a timestamptz is a Temporal.Instant.
    assert.match(source, /export interface ProjectRow \{[^}]*\n  created_at: Temporal\.Instant;/);
    // A composite type, TypeRow: the demo's profile (with the picture's path) next to its table profiles.
    assert.match(source, /export interface ProfileTypeRow \{[^}]*\n  avatar_path: string \| null;/);
    assert.match(source, /export interface ProfileRow \{\n  user_id: string;/);
    // By the name chosen (--rename: unobase.yaml's types.names), where it's used too.
    assert.match(source, /export interface HintedThing \{/);
    assert.match(source, /\n  hinted: \{ args: \{\}; returns: HintedThing \};/);
    // One row or none, said by @nullable.
    assert.match(source, /\n  find_hinted: \{ args: \{ label: string \}; returns: HintedThing \| null \};/);
    // The methods it answers, for client.rpc.
    assert.match(source, /\n  change_it: \{ args: \{ id: number \}; returns: number; method: 'PUT' \| 'DELETE' \};/);
    assert.match(source, /export type SpecMood = 'happy' \| 'sad';/);
    // null where the default is NULL; a domain over a domain is a number.
    assert.match(source, /\n  set_due: \{ args: \{ due\?: Temporal\.PlainDate \| null; id: number; label\?: string; stock\?: number \}; returns: number; method: 'GET' \| 'POST' \};/);
    // Not the framework's (ub), nor Flyway's history table.
    assert.doesNotMatch(source, /interface (User|Session|StoredFile|Job)\b/);
    assert.doesNotMatch(source, /FlywaySchemaHistory|flyway/i);
    // A partitioned table: one interface, its partitions none.
    assert.match(
      source,
      /export interface SpecEventRow \{\n  at: Temporal\.PlainDate;\n  amount: string;\n  big: number \| null;\n  local: Temporal\.PlainDateTime \| null;\n  clock: Temporal\.PlainTime \| null;\n  span: Temporal\.Duration \| null;\n\}/,
    );
    assert.doesNotMatch(source, /SpecEvent2026/);
    // A view, ViewRow: no column is NOT NULL in PostgreSQL; @not-null on the view says which are.
    assert.match(source, /\/\*\* Totals\. \*\/\nexport interface SpecTotalViewRow \{\n  at: Temporal\.PlainDate;\n  amount: string \| null;\n\}/);
    // The values map: the client reads list_my_projects' dates as Temporal values.
    assert.match(source, /export const values = \{\n  functions: \{\n[^]*\n    list_my_projects: \[\{ created_at: 'instant' \}\],\n/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('x-kind (a view or a composite type, not a table) is for unobase types: not in the public document', async () => {
  assert.doesNotMatch(JSON.stringify(await document()), /x-kind/);
});
