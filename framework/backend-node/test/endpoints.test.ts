import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { Hono } from 'hono';

import { isOpenPath } from '../src/app.ts';
import { createErrorHandler } from '../src/errors.ts';
import { hashPassword, verifyPassword } from '../src/auth/passwords.ts';
import { hashToken, newToken } from '../src/auth/tokens.ts';
import { argumentProblem, ident, literal, querySql, type RpcFunction } from '../src/rpc/function.ts';
import { contentDisposition, isoTimestamp, mediaType } from '../src/storage/routes.ts';
import { LocalFileStore } from '../src/storage/store.ts';

// ---- Auth ----------------------------------------------------------------------------------------

/** Made by the Java backend's encoder (Spring Security 7.2 DelegatingPasswordEncoder) for this password. */
const SPRING_HASH = '{bcrypt}$2a$10$v.xv5b9YhKH4zWJK2jESP.9sHnvmd1kRLuUii9hkrkXZbd8y3OF8G';

test('passwords hashed by Spring are accepted', async () => {
  assert.equal(await verifyPassword('correct-horse-battery', SPRING_HASH), true);
  assert.equal(await verifyPassword('wrong-password', SPRING_HASH), false);
});

test('hashes are written in the Spring format and verify', async () => {
  const hash = await hashPassword('correct-horse-battery');
  assert.match(hash, /^\{bcrypt\}\$2b\$10\$[./A-Za-z0-9]{53}$/);
  assert.equal(await verifyPassword('correct-horse-battery', hash), true);
});

test('unknown hash formats and passwords over 72 bytes never match', async () => {
  assert.equal(await verifyPassword('x', SPRING_HASH.slice('{bcrypt}'.length)), false);
  assert.equal(await verifyPassword('x', '{noop}x'), false);
  assert.equal(await verifyPassword('a'.repeat(73), await hashPassword('a'.repeat(72))), false);
});

test('session tokens: 32 random bytes in base64url, stored as SHA-256 hex', () => {
  assert.match(newToken(), /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(newToken(), newToken());
  assert.equal(hashToken('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('open paths, like the Java security rules', () => {
  for (const path of [
    '/auth/signup',
    '/auth/login',
    '/auth/logout',
    '/rpc/hello',
    '/actuator/health',
    '/actuator/health/db',
    // Public files (docs/storage.md)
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
    const app = new Hono();
    app.onError(createErrorHandler(devMode));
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
    returnType: 'private.projects',
    args: [
      { name: 'project_name', type: 'text', hasDefault: false },
      { name: 'tags', type: 'text[]', hasDefault: true },
      { name: 'meta', type: 'jsonb', hasDefault: true },
    ],
  });
  const body = 'CAST(CAST($1 AS text) AS jsonb)';
  assert.equal(
    querySql(create, new Set(['project_name', 'tags', 'meta'])),
    'SELECT CAST(to_jsonb(r) AS text) FROM public."create_project"(' +
      `"project_name" => CAST((${body} ->> 'project_name') AS text), ` +
      `"tags" => CAST(ARRAY(SELECT jsonb_array_elements_text(${body} -> 'tags')) AS text[]), ` +
      `"meta" => CAST((${body} -> 'meta') AS jsonb)) AS r`,
  );
  assert.equal(
    querySql(create, new Set(['project_name'])),
    `SELECT CAST(to_jsonb(r) AS text) FROM public."create_project"("project_name" => CAST((${body} ->> 'project_name') AS text)) AS r`,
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

// ---- Storage -------------------------------------------------------------------------------------

test('timestamps: ISO 8601 in UTC, trailing zeros removed, like Java', () => {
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
