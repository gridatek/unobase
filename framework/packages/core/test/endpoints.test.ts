import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { hashToken, sessionKey } from '../../core/src/tokens.ts';
import { methodsOf, type RpcArg } from '../../rpc/src/function.ts';
import { contentDisposition, isoTimestamp, mediaType } from '../../storage/src/routes.ts';
import { LocalFileStore } from '../../storage/src/store.ts';

// ---- Auth ----------------------------------------------------------------------------------------

test('a token is hashed as SHA-256 hex', () => {
  assert.equal(hashToken('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('a session has one key, from the bearer token or the signed cookie value', () => {
  assert.equal(sessionKey('abc'), hashToken('abc'));
  assert.equal(sessionKey('abc.c2lnbmF0dXJl'), hashToken('abc'));
  assert.equal(sessionKey('abc.c2lnbmF0dXJl%3D'), hashToken('abc'));
});

// ---- RPC -----------------------------------------------------------------------------------------

test('methods: POST without a hint; @method lists them, the first the main one; GET and QUERY only to read', () => {
  const arg = (name: string, type: string, category: string): RpcArg => {
    const value = { name: type.replace('[]', ''), category };
    return { name, type, value: type.endsWith('[]') ? { name: `_${value.name}`, category: 'A', element: value } : value, hasDefault: false };
  };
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
