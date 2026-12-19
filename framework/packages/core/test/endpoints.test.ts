import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { isOpenPath } from '@unobase/testing';

import { errorJson } from '../src/errors.ts';
import { TestApp } from './router-app.ts';
import { hashToken, newToken, sessionKey } from '../../core/src/tokens.ts';
import { argumentProblem, ident, literal, methodsOf, querySql, type RpcArg, type RpcFunction } from '../../rpc/src/function.ts';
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

test('PostgreSQL errors, by SQLSTATE: the client errors with their message, the others a 500 without it', () => {
  const answer = (code: string) => {
    const { status, body } = errorJson(Object.assign(new Error('from SQL'), { name: 'PostgresError', code }), false);
    return [status, body.error, body.message];
  };
  const errors = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(answer('42501'), [403, 'forbidden', 'from SQL']);
    assert.deepEqual(answer('P0001'), [400, 'function_error', 'from SQL']); // RAISE EXCEPTION
    assert.deepEqual(answer('P0002'), [404, 'not_found', 'from SQL']); // no data found
    assert.deepEqual(answer('23505'), [409, 'conflict', 'from SQL']); // a unique constraint
    assert.deepEqual(answer('23P01'), [409, 'conflict', 'from SQL']); // an exclusion constraint
    // The other constraints (not null, foreign key, check), and bad data.
    for (const code of ['23502', '23503', '23514', '22P02', '22023']) {
      assert.deepEqual(answer(code), [400, 'invalid_input', 'from SQL'], code);
    }
    // The SQL's own bugs (too many rows, a failed ASSERT, no such table), a deadlock, a timeout.
    for (const code of ['P0003', 'P0004', '42P01', '40P01', '57014']) {
      assert.deepEqual(answer(code), [500, 'internal_error', 'Internal error'], code);
    }
  } finally {
    console.error = errors;
  }
});

test("a constraint's error names the constraint; no other error does", () => {
  const body = (code: string, constraint_name?: string) =>
    errorJson(Object.assign(new Error('from SQL'), { name: 'PostgresError', code, constraint_name }), false).body;
  for (const code of ['23505', '23P01']) {
    assert.deepEqual(body(code, 'labels_name_key'), { error: 'conflict', message: 'from SQL', constraint: 'labels_name_key' });
  }
  for (const code of ['23503', '23514']) {
    assert.deepEqual(body(code, 'labels_check'), { error: 'invalid_input', message: 'from SQL', constraint: 'labels_check' });
  }
  // Not null: PostgreSQL names the column, not a constraint.
  assert.deepEqual(body('23502'), { error: 'invalid_input', message: 'from SQL' });
  // Only a constraint's error.
  assert.deepEqual(body('P0001', 'x'), { error: 'function_error', message: 'from SQL' });
  const errors = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(body('XX000', 'x'), { error: 'internal_error', message: 'Internal error' });
  } finally {
    console.error = errors;
  }
});

test("a project's own ERRCODE is the error's code, with its message; PostgreSQL's codes, known or not, stay hidden", () => {
  const answer = (code: string) => {
    const { status, body } = errorJson(Object.assign(new Error('from SQL'), { name: 'PostgresError', code }), false);
    return [status, body];
  };
  for (const code of ['AP001', 'SHOP1', '99001']) {
    assert.deepEqual(answer(code), [400, { error: code, message: 'from SQL' }], code);
  }
  const errors = console.error;
  console.error = () => {};
  try {
    // The last one: a code PostgreSQL doesn't have today, in a class of its own.
    for (const code of ['XX000', '08006', '0A000', 'HV000', 'F0000', '53300', '42ZZZ']) {
      assert.deepEqual(answer(code), [500, { error: 'internal_error', message: 'Internal error' }], code);
    }
    // Not a SQLSTATE: the driver's own codes.
    assert.deepEqual(answer('CONNECTION_CLOSED'), [500, { error: 'internal_error', message: 'Internal error' }]);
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
    querySql(create, new Set(['project_name', 'tags', 'meta'])),
    'SELECT CAST(to_jsonb(public."create_project"(' +
      `"project_name" => CAST((${body} ->> 'project_name') AS text), ` +
      `"tags" => CAST(ARRAY(SELECT jsonb_array_elements_text(${body} -> 'tags')) AS text[]), ` +
      `"meta" => CAST((${body} -> 'meta') AS jsonb))) AS text)`,
  );
  assert.equal(
    querySql(create, new Set(['project_name'])),
    `SELECT CAST(to_jsonb(public."create_project"("project_name" => CAST((${body} ->> 'project_name') AS text))) AS text)`,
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
