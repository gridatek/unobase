import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { isOpenPath } from '@unobase/testing';

import { TestApp } from './router-app.ts';
import { hashToken, newToken, sessionKey } from '../../core/src/tokens.ts';
import {
  argumentProblem,
  ident,
  jsonName,
  literal,
  methodsOf,
  querySql,
  type RpcArg,
  type RpcFunction,
  type Shape,
} from '../../rpc/src/function.ts';
import { namingWarnings } from '../../rpc/src/registry.ts';
import { contentDisposition, isoTimestamp, mediaType } from '../../storage/src/routes.ts';
import { LocalFileStore } from '../../storage/src/store.ts';

// ---- Auth ----------------------------------------------------------------------------------------

test('link tokens: 32 random bytes in base64url, stored as SHA-256 hex', () => {
  assert.match(newToken(), /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(newToken(), newToken());
  assert.equal(hashToken('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('a session has one key, from the bearer token or the signed cookie value', () => {
  assert.equal(sessionKey('abc'), hashToken('abc'));
  assert.equal(sessionKey('abc.c2lnbmF0dXJl'), hashToken('abc'));
  assert.equal(sessionKey('abc.c2lnbmF0dXJl%3D'), hashToken('abc'));
});

test('open paths', () => {
  for (const path of [
    '/auth/signup',
    '/auth/login',
    '/auth/logout',
    '/rpc/hello',
    '/actuator/health',
    '/actuator/health/db',
    // Public files (docs/features/storage.md)
    '/storage/public/0b9f5c1e-1111-4222-8333-944455556666',
  ]) {
    assert.equal(isOpenPath(path), true, path);
  }
  for (const path of ['/auth/me', '/storage/files', '/custom/x', '/', '/rpcx', '/actuator/info']) {
    assert.equal(isOpenPath(path), false, path);
  }
});

test('unexpected errors show their cause only in dev mode', async () => {
  const response = async (devMode: boolean) => {
    const app = new TestApp(devMode);
    app.get('/boom', () => {
      throw new Error('connection lost');
    });
    const res = await app.request('/boom');
    return { status: res.status, body: await res.json() };
  };
  const errors = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(await response(false), {
      status: 500,
      body: { error: 'internal_error', message: 'Internal error' },
    });
    assert.deepEqual(await response(true), {
      status: 500,
      body: { error: 'internal_error', message: 'connection lost' },
    });
  } finally {
    console.error = errors;
  }
});

// ---- RPC -----------------------------------------------------------------------------------------

const fn = (overrides: Partial<RpcFunction>): RpcFunction => ({
  name: 'f',
  returnsSet: false,
  returnKind: 'b',
  returnType: 'text',
  args: [],
  ...overrides,
});

test('quoting', () => {
  assert.equal(ident('my"name'), '"my""name"');
  assert.equal(literal("it's"), "'it''s'");
});

test('the SQL call passes only provided arguments, cast from the JSON body', () => {
  const create = fn({
    name: 'create_project',
    returnKind: 'c',
    returnType: 'protected.projects',
    args: [
      { name: 'project_name', type: 'text', hasDefault: false },
      { name: 'tags', type: 'text[]', hasDefault: true },
      { name: 'meta', type: 'jsonb', hasDefault: true },
    ],
  });
  const body = 'CAST(CAST($1 AS text) AS jsonb)';
  assert.equal(
    querySql(create, new Set(['projectName', 'tags', 'meta'])),
    'SELECT CAST(to_jsonb(public."create_project"(' +
      `"project_name" => CAST((${body} ->> 'projectName') AS text), ` +
      `"tags" => CAST(ARRAY(SELECT jsonb_array_elements_text(${body} -> 'tags')) AS text[]), ` +
      `"meta" => CAST((${body} -> 'meta') AS jsonb))) AS text)`,
  );
  assert.equal(
    querySql(create, new Set(['projectName'])),
    `SELECT CAST(to_jsonb(public."create_project"("project_name" => CAST((${body} ->> 'projectName') AS text))) AS text)`,
  );
});

test('the result shape follows the return type', () => {
  assert.equal(querySql(fn({}), new Set()), 'SELECT CAST(to_jsonb(public."f"()) AS text)');
  assert.equal(querySql(fn({ returnType: 'void', returnKind: 'p' }), new Set()), 'SELECT public."f"()');
  assert.equal(
    querySql(fn({ returnsSet: true, returnKind: 'c' }), new Set()),
    `SELECT CAST(coalesce(jsonb_agg(to_jsonb(r)), CAST('[]' AS jsonb)) AS text) FROM public."f"() AS r`,
  );
});

test('unknown and missing arguments', () => {
  const hello = fn({ args: [{ name: 'name', type: 'text', hasDefault: true }] });
  assert.equal(argumentProblem(hello, new Set()), null);
  assert.deepEqual(argumentProblem(hello, new Set(['z', 'a'])), {
    code: 'unknown_argument',
    message: 'Unknown argument(s): a, z',
  });
  const two = fn({
    args: [
      { name: 'b', type: 'text', hasDefault: false },
      { name: 'a', type: 'text', hasDefault: false },
    ],
  });
  assert.deepEqual(argumentProblem(two, new Set()), { code: 'missing_argument', message: 'Missing argument(s): a, b' });
  // By their JSON names: project_name is projectName.
  const create = fn({ args: [{ name: 'project_name', type: 'text', hasDefault: false }] });
  assert.equal(argumentProblem(create, new Set(['projectName'])), null);
  assert.deepEqual(argumentProblem(create, new Set(['project_name'])), {
    code: 'unknown_argument',
    message: 'Unknown argument(s): project_name',
  });
  assert.deepEqual(argumentProblem(create, new Set()), { code: 'missing_argument', message: 'Missing argument(s): projectName' });
});

test("JSON names: a snake_case SQL name in camelCase; any other name as written", () => {
  for (const [sql, json] of [
    ['id', 'id'],
    ['created_at', 'createdAt'],
    ['owner_id', 'ownerId'],
    ['file2_id', 'file2Id'],
    ['a__b', 'aB'],
    ['_private', 'private'],
    ['trailing_', 'trailing'],
    ['createdAt', 'createdAt'],
    ['avatarURL', 'avatarURL'],
    ['Name', 'Name'],
  ]) {
    assert.equal(jsonName(sql!), json, sql);
  }
});

const value: Shape = { kind: 'value' };

test('results: the fields of a row or a composite type by their JSON names, built by PostgreSQL', () => {
  const row: Shape = { kind: 'object', fields: [{ name: 'id', shape: value }, { name: 'owner_id', shape: value }] };
  assert.equal(
    querySql(fn({ returnsSet: true, returnKind: 'c', result: row }), new Set()),
    "SELECT CAST(coalesce(jsonb_agg(CASE WHEN to_jsonb(r) IS NULL THEN NULL ELSE jsonb_build_object('id', to_jsonb((r).\"id\"), " +
      "'ownerId', to_jsonb((r).\"owner_id\")) END), CAST('[]' AS jsonb)) AS text) FROM public.\"f\"() AS r",
  );
  // One value: a function that returns no row gives null, as before.
  assert.equal(
    querySql(fn({ returnKind: 'c', result: row }), new Set()),
    "SELECT CAST(CASE WHEN to_jsonb(x.v) IS NULL THEN NULL ELSE jsonb_build_object('id', to_jsonb((x.v).\"id\"), " +
      "'ownerId', to_jsonb((x.v).\"owner_id\")) END AS text) FROM (SELECT public.\"f\"() AS v) AS x",
  );
  // Nothing to rename: as PostgreSQL writes it.
  const plain: Shape = { kind: 'object', fields: [{ name: 'id', shape: value }, { name: 'name', shape: value }] };
  assert.equal(
    querySql(fn({ returnsSet: true, returnKind: 'c', result: plain }), new Set()),
    `SELECT CAST(coalesce(jsonb_agg(to_jsonb(r)), CAST('[]' AS jsonb)) AS text) FROM public."f"() AS r`,
  );
  // Nested: a composite field, and an array of them; jsonb values are data, as written.
  const item: Shape = { kind: 'object', fields: [{ name: 'item_id', shape: value }] };
  const nested: Shape = {
    kind: 'object',
    fields: [
      { name: 'first_item', shape: item },
      { name: 'all_items', shape: { kind: 'array', of: item } },
    ],
  };
  const sql = querySql(fn({ returnsSet: true, returnKind: 'c', result: nested }), new Set());
  assert.match(sql, /'firstItem', CASE WHEN to_jsonb\(\(r\)\."first_item"\) IS NULL THEN NULL ELSE jsonb_build_object\('itemId'/);
  assert.match(sql, /'allItems', CASE WHEN \(r\)\."all_items" IS NULL THEN NULL ELSE coalesce\(\(SELECT jsonb_agg\(/);
  assert.match(sql, /generate_subscripts\(\(r\)\."all_items", 1\)/);
  // More than 50 fields: jsonb_build_object takes at most 100 arguments, so the object is built in parts.
  const wide: Shape = {
    kind: 'object',
    fields: Array.from({ length: 60 }, (_, i) => ({ name: `field_${i}`, shape: value })),
  };
  const parts = querySql(fn({ returnsSet: true, returnKind: 'c', result: wide }), new Set()).match(/jsonb_build_object\(/g);
  assert.equal(parts?.length, 2);
});

test("SQL names not in snake_case, warned about: the functions', their arguments', their results' fields, the tables'", () => {
  const item: Shape = { kind: 'object', fields: [{ name: 'itemId', shape: value }, { name: 'label', shape: value }] };
  const functions = [
    fn({ name: 'listOrders', args: [{ name: 'pageSize', type: 'integer', hasDefault: true }] }),
    fn({
      name: 'order_lines',
      args: [{ name: 'order_id', type: 'uuid', hasDefault: false }],
      result: { kind: 'object', fields: [{ name: 'line_id', shape: value }, { name: 'items', shape: { kind: 'array', of: item } }] },
    }),
    // The same type in two results: once.
    fn({ name: 'first_item', result: item }),
  ];
  const tables = [
    { schema: 'protected', table: 'orders', column: 'created_at' },
    { schema: 'protected', table: 'orders', column: 'totalPrice' },
    { schema: 'protected', table: 'LineItems', column: 'id' },
  ];
  const hint = 'SQL names are snake_case, the API gives them in camelCase (docs/get-started/backend.md, "Endpoints")';
  assert.deepEqual(namingWarnings(functions, tables), [
    `public.listOrders is not snake_case: ${hint}`,
    `public.listOrders's argument pageSize is not snake_case: ${hint}`,
    `public.order_lines's result field itemId is not snake_case: ${hint}`,
    `protected.orders.totalPrice is not snake_case: ${hint}`,
    `protected.LineItems is not snake_case: ${hint}`,
  ]);
  assert.deepEqual(namingWarnings([fn({ name: 'hello' })], [{ schema: 'protected', table: 'projects', column: 'owner_id' }]), []);
});

test('methods: POST without a hint; @method lists them, the first the main one; GET and QUERY only to read', () => {
  const arg = (name: string, type: string, category: string): RpcArg => ({ name, type, category, hasDefault: false });
  const of = (comment: string | null, volatility = 'v', args: RpcArg[] = []) => methodsOf({ comment, volatility, args });
  assert.deepEqual(of(null), { methods: ['POST'], problems: [] });
  assert.deepEqual(of('Lists things.'), { methods: ['POST'], problems: [] });
  // In the comment, on a line of its own, like the other hints: any order, the first is the main one.
  assert.deepEqual(of('Things.\n@method get, query', 's'), { methods: ['GET', 'QUERY'], problems: [] });
  assert.deepEqual(of('@method DELETE,post'), { methods: ['DELETE', 'POST'], problems: [] });
  assert.deepEqual(of('@method put patch', 'i'), { methods: ['PUT', 'PATCH'], problems: [] });
  // GET and QUERY are safe: a function that may change data (VOLATILE) can't answer them.
  assert.deepEqual(of('@method get, post'), {
    methods: ['POST'],
    problems: ['@method get: GET and QUERY only read, so the function must be STABLE or IMMUTABLE'],
  });
  assert.deepEqual(of('@method query'), {
    methods: [],
    problems: ['@method query: GET and QUERY only read, so the function must be STABLE or IMMUTABLE'],
  });
  assert.deepEqual(of('@method fetch, post'), {
    methods: ['POST'],
    problems: ['@method fetch: not a method (get, query, post, put, patch, delete)'],
  });
  // GET's arguments come from the query string: simple types, arrays of them; JSON and rows need QUERY.
  const simple = [arg('name', 'text', 'S'), arg('n', 'integer', 'N'), arg('id', 'uuid', 'U'), arg('tags', 'text[]', 'S')];
  assert.deepEqual(of('@method get', 's', simple), { methods: ['GET'], problems: [] });
  assert.deepEqual(of('@method get, query', 's', [arg('filter', 'jsonb', 'U')]), {
    methods: ['QUERY'],
    problems: [
      '@method get: its arguments come from the query string (text, numbers, booleans, dates, uuids, enums, arrays of them), not filter jsonb: QUERY takes a JSON body',
    ],
  });
});

// ---- Storage -------------------------------------------------------------------------------------

test('timestamps: ISO 8601 in UTC, trailing zeros removed', () => {
  assert.equal(isoTimestamp('2026-12-04T16:43:32.066118'), '2026-12-04T16:43:32.066118Z');
  assert.equal(isoTimestamp('2026-12-04T16:43:32.066100'), '2026-12-04T16:43:32.0661Z');
  assert.equal(isoTimestamp('2026-12-04T16:43:30.000000'), '2026-12-04T16:43:30Z');
});

test('content types: valid media types are kept, anything else is octet-stream', () => {
  assert.equal(mediaType('text/plain'), 'text/plain');
  assert.equal(mediaType('text/plain; charset=utf-8'), 'text/plain; charset=utf-8');
  assert.equal(mediaType('image/svg+xml'), 'image/svg+xml');
  assert.equal(mediaType('nonsense'), 'application/octet-stream');
  assert.equal(mediaType('text/plain\r\nX-Evil: 1'), 'application/octet-stream');
});

test('content disposition: ASCII names quoted, others also as RFC 5987', () => {
  assert.equal(contentDisposition('hello.txt'), 'attachment; filename="hello.txt"');
  assert.equal(contentDisposition('say "hi"\\.txt'), 'attachment; filename="say \\"hi\\"\\\\.txt"');
  assert.equal(
    contentDisposition('été 😀.txt'),
    `attachment; filename="_t_ _.txt"; filename*=UTF-8''%C3%A9t%C3%A9%20%F0%9F%98%80.txt`,
  );
});

test('local file store: put, get, delete; keys must be UUIDs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'unobase-store-'));
  try {
    const store = new LocalFileStore(root);
    const key = crypto.randomUUID();
    await store.put(key, new TextEncoder().encode('hello'));
    assert.equal(await new Response(await store.get(key)).text(), 'hello');
    await store.delete(key);
    await assert.rejects(store.get(key), /ENOENT/);
    await store.delete(key);
    await assert.rejects(store.put('../escape', new Uint8Array([1])), /Invalid storage key/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
