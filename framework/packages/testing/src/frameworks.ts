/**
 * One scenario for every framework adapter (docs/get-started/backend.md, "Frameworks"): the framework's routes answer through the
 * adapter, and the project's routes, in the framework's own app, get who is calling, the CORS headers, their bodies and
 * the framework's errors. Each adapter's test gives its app with the same project routes:
 *
 * - `GET /custom/me`: `{ email }` of `getCurrentUserOrThrow`;
 * - `POST /custom/echo`: `{ email, body }`, the JSON body read by the framework itself;
 * - `POST /custom/import`: `{ length }` of the body's `text`, the framework's own limit raised to 200 KB;
 * - `GET /custom/open/private`: `"private"`, not in `publicRoutes`, though `/custom/open/:name` matches it too;
 * - `GET /custom/open/:name`: `{ name }`, in `publicRoutes`;
 * - `GET /custom/open/:group/:item` and `DELETE /custom/:kind/:id`: `"private"`, not in `publicRoutes`;
 * - `GET /custom/open/export`, `/custom/open/all` (one route with a list of paths, where the framework has them) and
 *   `/custom/open/report-1` (a regular expression, likewise): `"private"`, not in `publicRoutes`;
 * - `GET /custom/open/pages` and every address that starts with it: `"private"`, not in `publicRoutes`;
 * - `GET /custom/boom`: throws `new ApiError(409, 'conflict', 'Boom')`;
 * - `GET /custom/taken`: `ub.db.fn.taken()`, which raises a unique violation;
 * - `GET /custom/admin`: `"admin"`, behind the framework's role check for `admin`;
 * - `GET /custom/crash`: throws `new Error('secret detail')`;
 * - `GET /custom/limited`: one call an hour, by `ub.rateLimitOrThrow()`;
 * - `GET /custom/who`: `{ id }`, `ub.user_id()` in the caller's transaction, in `publicRoutes`;
 * - `POST /custom/stream`: `{ email, bytes }`, a `text/raw` body read by the route itself (`readStream`);
 * - `GET /custom/nested`: `{ same }`, whether a transaction in another one is the same (`nestedTransactions`);
 * - `GET` and `POST /custom/work/:seconds`: `fn.work(seconds)` in the caller's transaction;
 * - `GET /custom/busy`: a 503 as the framework writes it, with the message `Back in 5 minutes`.
 *
 * Errors and unknown paths go through the adapter's own handlers (`unobaseErrorHandler`, `unobaseNotFoundHandler`). The
 * NestJS module answers an `ApiError` and PostgreSQL's errors; bugs and unknown paths are Nest's.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { Agent, request as httpRequest, type RequestOptions } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { after, before, test } from 'node:test';

import { auth } from '@unobase/auth';
import { realtime } from '@unobase/realtime';
import { rpc } from '@unobase/rpc';
import { storage } from '@unobase/storage';
import type { Db, Unobase, UnobaseOptions } from '@unobase/core';
import type { TestServer } from './server.ts';
import type { Database } from './database.ts';
import { openSocket } from './socket.ts';

const ORIGIN = 'https://app.example.com';

/** `GET /custom/nested`: a service that opens a transaction, called by another one from its own. */
export function nestedTransactions(db: Pick<Db, 'transaction'>): Promise<{ same: boolean }> {
  return db.transaction(async (sql) => {
    // Long enough for every request of the test to hold its connection.
    const [outer] = await sql`SELECT pg_current_xact_id()::text AS id, pg_sleep(0.3)`;
    const [inner] = await db.transaction((again) => again`SELECT pg_current_xact_id()::text AS id`);
    return { same: outer!.id === inner!.id };
  });
}

/** `POST /custom/stream`: a route that listens to its request's events, and asks who is calling in one. */
export function readStream(body: Readable, ub: Unobase): Promise<{ email: string; bytes: number }> {
  return new Promise((resolve, reject) => {
    let bytes = 0;
    body.on('data', (chunk: Uint8Array) => (bytes += chunk.length));
    body.on('end', () => {
      try {
        resolve({ email: ub.getCurrentUserOrThrow().email, bytes });
      } catch (error) {
        reject(error as Error);
      }
    });
  });
}

export function frameworkTests(
  framework: string,
  startDatabase: () => Promise<Database>,
  serveApp: (options: UnobaseOptions) => Promise<TestServer>,
): void {
  let db: Database;
  let server: TestServer;
  let storageDir: string;
  let token: string;

  before(async () => {
    db = await startDatabase();
    // A reading function answering QUERY and GET (@method), through the framework's request.
    await db.owner.unsafe(`
      CREATE FUNCTION fn.echo_filter(filter jsonb DEFAULT '{}', n integer DEFAULT 0) RETURNS jsonb STABLE LANGUAGE sql
        AS $$ SELECT jsonb_build_object('filter', filter, 'n', n) $$;
      COMMENT ON FUNCTION fn.echo_filter(jsonb, integer) IS E'@method query, post';
      CREATE FUNCTION fn.echo_n(n integer) RETURNS integer STABLE LANGUAGE sql AS $$ SELECT n $$;
      COMMENT ON FUNCTION fn.echo_n(integer) IS E'@method get';
      CREATE FUNCTION fn.import_filter(filter text) RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('length', length(filter)) $$;
      COMMENT ON FUNCTION fn.import_filter(text) IS E'Imports.\\n@max-body-size-kb 200';
      CREATE FUNCTION fn.small_filter(filter text) RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('length', length(filter)) $$;
      COMMENT ON FUNCTION fn.small_filter(text) IS '@max-body-size-kb 1';
      CREATE FUNCTION fn.echo_public(name text DEFAULT 'nobody') RETURNS text LANGUAGE sql AS $$ SELECT name $$;
      COMMENT ON FUNCTION fn.echo_public(text) IS '@public';
      CREATE FUNCTION fn.slow() RETURNS void LANGUAGE sql AS $$ SELECT pg_sleep(20) $$;
      CREATE TABLE public.finished (seconds integer);
      CREATE FUNCTION fn.work(seconds integer) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$
        BEGIN PERFORM pg_sleep(seconds); INSERT INTO public.finished VALUES (seconds); END $$;
      CREATE FUNCTION fn.taken() RETURNS void LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'Name taken' USING ERRCODE = 'unique_violation', CONSTRAINT = 'things_name_key'; END $$;`);
    storageDir = mkdtempSync(join(tmpdir(), 'unobase-frameworks-'));
    server = await serveApp({
      settings: {
        ...db.env(),
        port: '0',
        'max-body-size-kb': '80',
        'function-timeout-seconds': '3',
        'storage.max-file-size-mb': '1',
        'storage.local.path': join(storageDir, 'files'),
        'frontends.web.url': 'http://localhost:10100',
        'frontends.dashboard.url': ORIGIN,
      },
      features: [auth(), rpc(), storage(), realtime()],
      publicRoutes: ['/custom/open/:name', '/custom/who'],
    });
  });

  after(async () => {
    await server?.close();
    await db?.stop();
    if (storageDir) rmSync(storageDir, { recursive: true, force: true });
  });

  const call = (path: string, init: RequestInit & { auth?: boolean } = {}) => {
    const headers = new Headers(init.headers);
    if (init.auth !== false && token) headers.set('Authorization', `Bearer ${token}`);
    return fetch(`http://localhost:${server.port}${path}`, { ...init, headers });
  };
  const json = async (response: Response) => (await response.json()) as any;
  /** A request (by default a visitor's GET) whose address is sent as it is written. */
  const sentAsIs = (path: string, options: RequestOptions = {}, requestBody?: string | Buffer) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = httpRequest({ host: 'localhost', port: server.port, path, timeout: 5000, ...options }, async (res) => {
        let body = '';
        for await (const chunk of res) body += String(chunk);
        resolve({ status: res.statusCode!, body });
      });
      req.on('error', reject);
      req.on('timeout', () => req.destroy(new Error(`no answer: ${path}`)));
      req.end(requestBody);
    });

  const jsonType = { 'Content-Type': 'application/json' };
  /** Posts `{"<field>": "xxx…"}`, of exactly this size. */
  const send = async (path: string, field: string, size: number, { chunked = false, login = true } = {}) => {
    const around = JSON.stringify({ [field]: '' });
    const text = JSON.stringify({ [field]: 'x'.repeat(size - around.length) });
    assert.equal(text.length, size);
    const body = chunked ? new Blob([text]).stream() : text;
    const response = await call(path, { method: 'POST', auth: login, headers: jsonType, body, duplex: 'half' } as RequestInit);
    return { status: response.status, body: await json(response) };
  };

  /** The answer to a request whose body is announced but never sent whole, or goes on until the answer. */
  const neverWhole = (path: string, headers: string[], login = true) =>
    new Promise<{ status: number; body: unknown }>((resolve, reject) => {
      const endless = !headers.some((header) => header.startsWith('Content-Length'));
      const chunk = Buffer.from(`4000\r\n${'x'.repeat(0x4000)}\r\n`);
      const socket = connect(server.port, 'localhost', () => {
        const lines = [`POST ${path} HTTP/1.1`, 'Host: localhost', ...(login ? [`Authorization: Bearer ${token}`] : [])];
        socket.write([...lines, ...headers, ...(endless ? ['Transfer-Encoding: chunked'] : []), '', ''].join('\r\n'));
        if (endless) more();
        else socket.write('{"text":"x');
      });
      const more = () => {
        while (!socket.destroyed && socket.write(chunk));
      };
      const timeout = setTimeout(() => socket.destroy(new Error(`no answer: ${path} ${headers.join(', ')}: ${answer}`)), 5000);
      let answer = '';
      if (endless) socket.on('drain', more);
      socket.on('data', (data) => {
        answer += String(data);
        const body = /\{.*\}/s.exec(answer)?.[0];
        if (!body) return;
        clearTimeout(timeout);
        resolve({ status: Number(answer.split(' ')[1]), body: JSON.parse(body) });
        socket.destroy();
      });
      socket.on('error', (e) => {
        clearTimeout(timeout);
        reject(new Error(`${path} ${headers.join(', ')}: ${e.message}`));
      });
      socket.on('close', () => {
        clearTimeout(timeout);
        reject(new Error(`closed without an answer: ${path} ${headers.join(', ')}`));
      });
    });

  test(`${framework}: health, and the access rule on the project's routes`, async () => {
    assert.deepEqual(await json(await call('/api/health')), { status: 'UP' });
    const anonymous = await call('/custom/me', { auth: false });
    assert.equal(anonymous.status, 401);
    assert.equal((await json(anonymous)).error, 'unauthorized');
  });

  test(`${framework}: signup through the adapter, then the user in a project route`, async () => {
    const email = `frameworks-${randomUUID()}@example.com`;
    const signup = await call('/api/auth/sign-up/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'correct-horse-battery', name: '' }),
    });
    assert.equal(signup.status, 200);
    assert.match(signup.headers.get('Set-Cookie') ?? '', /HttpOnly/);
    token = signup.headers.get('set-auth-token')!;
    assert.deepEqual(await json(await call('/custom/me')), { email });
    // The cookie works as well as the token.
    const cookie = signup.headers.get('Set-Cookie')!.split(';')[0]!;
    assert.deepEqual(await json(await call('/custom/me', { auth: false, headers: { Cookie: cookie } })), { email });
  });

  test(`${framework}: the project's route reads its own body: Unobase neither takes, checks nor limits it`, async () => {
    const echo = (body: string | ReadableStream) =>
      call('/custom/echo', { method: 'POST', headers: jsonType, body, duplex: 'half' } as RequestInit);
    assert.deepEqual((await json(await echo('{"a":["x"],"b":1}'))).body, { a: ['x'], b: 1 });
    // In several parts, sent one after the other.
    const text = 'é'.repeat(30_000);
    const bytes = new TextEncoder().encode(JSON.stringify({ a: [1], text }));
    const parts = [bytes.slice(0, 5), bytes.slice(5, 20_001), bytes.slice(20_001)];
    const stream = new ReadableStream({
      async pull(controller) {
        const part = parts.shift();
        if (!part) return controller.close();
        await new Promise((resolve) => setTimeout(resolve, 10));
        controller.enqueue(part);
      },
    });
    assert.deepEqual((await json(await echo(stream))).body, { a: [1], text });
    // Many at once: each route gets its own.
    const numbers = Array.from({ length: 50 }, (_, i) => i);
    const answers = await Promise.all(numbers.map(async (n) => (await json(await echo(`{"a":[${n}]}`))).body.a[0]));
    assert.deepEqual(answers, numbers);
    // Over max-body-size-kb: only the framework's own limit counts.
    for (const chunked of [false, true]) {
      const imported = await send('/custom/import', 'text', 200 * 1024, { chunked });
      assert.deepEqual(imported, { status: 200, body: { length: 200 * 1024 - 11 } }, `chunked: ${chunked}`);
    }
    // A client gone before the end of its body, then another.
    await new Promise<void>((resolve) => {
      const headers = { Authorization: `Bearer ${token}`, ...jsonType, 'Content-Length': 100 };
      const req = httpRequest({ host: 'localhost', port: server.port, path: '/custom/echo', method: 'POST', headers });
      req.on('error', () => resolve());
      req.write('{"a":', () => setTimeout(() => req.destroy(new Error('gone')), 20));
    });
    assert.equal((await echo('{"a":[1]}')).status, 200);
  });

  test(`${framework}: a body over max-body-size-kb is refused: SQL functions, logins`, async () => {
    const max = 80 * 1024;
    const tooLarge = { error: 'payload_too_large', message: 'The request body is too large (at most 80 KB)' };
    for (const chunked of [false, true]) {
      const sql = await send('/api/rpc/echo_filter', 'filter', max, { chunked });
      assert.deepEqual([sql.status, sql.body.filter.length], [200, max - 13], `chunked: ${chunked}`);
      assert.deepEqual(await send('/api/rpc/echo_filter', 'filter', max + 1, { chunked }), { status: 413, body: tooLarge }, `chunked: ${chunked}`);
      // A visitor: the login first.
      assert.equal((await send('/api/rpc/echo_filter', 'filter', max + 1, { chunked, login: false })).status, 401);
      // Open to everyone: the framework's own, and the login library's.
      for (const path of ['/api/auth/sign-in/email', '/api/auth/sign-up/email', '/api/auth/sign-in/social']) {
        assert.deepEqual(await send(path, 'email', max + 1, { chunked, login: false }), { status: 413, body: tooLarge }, `${path}, chunked: ${chunked}`);
      }
    }
    // Answered without waiting for the end of the body.
    for (const path of ['/api/rpc/echo_filter', '/api/auth/sign-in/email', '/api/auth/sign-in/social']) {
      for (const headers of [['Content-Type: application/json'], ['Content-Type: application/json', 'Content-Length: 1000000000']]) {
        assert.deepEqual(await neverWhole(path, headers), { status: 413, body: tooLarge }, `${path} ${headers.join(', ')}`);
      }
    }
    const form = 'Content-Type: multipart/form-data; boundary=x';
    const file = { status: 413, body: { error: 'payload_too_large', message: 'The file is too large (at most 1 MB)' } };
    assert.deepEqual(await neverWhole('/api/storage/files', [form]), file);
    assert.deepEqual(await neverWhole('/api/storage/files', [form, 'Content-Length: 1000000000']), file);
    // The connection can be used again.
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    const post = { method: 'POST', agent, headers: { ...jsonType, Authorization: `Bearer ${token}` } };
    try {
      for (const path of ['/api/rpc/echo_filter', '/api/auth/sign-in/email']) {
        const chunkedPost = { ...post, headers: { ...post.headers, 'Transfer-Encoding': 'chunked' } };
        assert.equal((await sentAsIs(path, post, 'x'.repeat(1_000_000))).status, 413, path);
        assert.equal((await sentAsIs(path, chunkedPost, 'x'.repeat(1_000_000))).status, 413, path);
        assert.equal((await sentAsIs('/custom/echo', post, '{"a":[1]}')).status, 200, path);
      }
    } finally {
      agent.destroy();
    }
  });

  test(`${framework}: a caller who leaves: the SQL function is stopped`, async () => {
    const running = async () =>
      (await db.owner`SELECT count(*)::int AS n FROM pg_stat_activity WHERE state = 'active' AND query LIKE '%"slow"%' AND pid <> pg_backend_pid()`)[0]!.n;
    const until = async (n: number) => {
      for (let i = 0; i < 100 && (await running()) !== n; i++) await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(await running(), n);
    };
    const leave = new AbortController();
    const slow = call('/api/rpc/slow', { method: 'POST', signal: leave.signal });
    await until(1);
    leave.abort();
    await assert.rejects(slow);
    await until(0);
  });

  const finished = async () => (await db.owner`SELECT count(*)::int AS n FROM public.finished`)[0]!.n as number;
  /** The queries of `/custom/work` in progress. */
  const working = async () =>
    (await db.owner`SELECT count(*)::int AS n FROM pg_stat_activity WHERE state = 'active' AND query LIKE '%fn.work(%' AND pid <> pg_backend_pid()`)[0]!.n as number;
  const eventually = async (value: () => Promise<number>, n: number) => {
    for (let i = 0; i < 100 && (await value()) !== n; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(await value(), n);
  };

  test(`${framework}: a caller who leaves the project's own route: a read stops, a change goes on to its end`, async (t) => {
    const logged = t.mock.method(console, 'error', () => {});
    const leaves = async (method: string) => {
      const leave = new AbortController();
      const answer = call('/custom/work/1', { method, signal: leave.signal });
      await eventually(working, 1);
      leave.abort();
      await assert.rejects(answer);
      await eventually(working, 0);
    };
    await leaves('GET');
    assert.equal(await finished(), 0);
    // A change may have a part elsewhere (a payment): its SQL isn't undone because a tab was closed.
    await leaves('POST');
    await eventually(finished, 1);
    // Nobody waits for the answer: no error to look into.
    assert.deepEqual(logged.mock.calls.map((c) => c.arguments.map(String).join(' ')), []);
  });

  test(`${framework}: the project's own queries have the functions' time limit: a 504`, async (t) => {
    const warned = t.mock.method(console, 'warn', () => {});
    const response = await call('/custom/work/10', { method: 'POST' });
    assert.equal(response.status, 504);
    assert.equal((await json(response)).error, 'timeout');
    assert.match(warned.mock.calls.map((c) => String(c.arguments[0])).join('\n'), /fn\.work.*\(function-timeout-seconds/s);
  });

  test(`${framework}: a transaction in another one is the same: many at once don't wait for each other for ever`, async () => {
    const answers = await Promise.all(
      Array.from({ length: 12 }, async () => {
        const response = await call('/custom/nested', { signal: AbortSignal.timeout(10_000) });
        return [response.status, await json(response)];
      }),
    );
    for (const answer of answers) assert.deepEqual(answer, [200, { same: true }]);
  });

  test(`${framework}: db.transaction runs as whoever is calling: a visitor too, on a public route`, async () => {
    assert.deepEqual(await json(await call('/custom/who', { auth: false })), { id: null });
    assert.match((await json(await call('/custom/who'))).id, /^[0-9a-f-]{36}$/);
  });

  test(`${framework}: ub.rateLimitOrThrow(): past the limit, a 429 that says when to come back`, async () => {
    assert.equal((await call('/custom/limited')).status, 200);
    const refused = await call('/custom/limited');
    const { retryAfter, ...body } = await json(refused);
    assert.deepEqual([refused.status, body], [429, { error: 'too_many_requests', message: 'Too many calls: try again in 60 minutes' }]);
    assert.ok(retryAfter > 3500 && retryAfter <= 3600, String(retryAfter));
  });

  test(`${framework}: who is calling: each request its own, many at once, once its body is read`, async () => {
    const callers: { email: string; token: string }[] = [];
    for (const name of ['ada', 'bob']) {
      const email = `${name}-${Date.now()}@example.com`;
      const body = JSON.stringify({ email, password: 'correct-horse-battery', name });
      const signup = await call('/api/auth/sign-up/email', { method: 'POST', auth: false, headers: jsonType, body });
      callers.push({ email, token: signup.headers.get('set-auth-token')! });
    }
    const wrong: unknown[] = [];
    await Promise.all(
      Array.from({ length: 40 }, async (_, i) => {
        const { email, token } = callers[i % 2]!;
        const [path, type] = i % 4 < 2 ? ['/custom/echo', 'application/json'] : ['/custom/stream', 'text/raw'];
        const headers = { 'Content-Type': type, Authorization: `Bearer ${token}` };
        const body = JSON.stringify({ text: 'x'.repeat(i % 8 < 4 ? 60_000 : 10) });
        const answer = await json(await call(path, { method: 'POST', auth: false, headers, body }));
        if (answer.email !== email) wrong.push([path, answer]);
      }),
    );
    assert.deepEqual(wrong, []);
  });

  test(`${framework}: a function's own limit, larger or smaller: @max-body-size-kb`, async () => {
    for (const [name, kb] of [['import_filter', 200], ['small_filter', 1]] as const) {
      const path = `/api/rpc/${name}`;
      const tooLarge = { error: 'payload_too_large', message: `The request body is too large (at most ${kb} KB)` };
      for (const chunked of [false, true]) {
        assert.deepEqual(await send(path, 'filter', kb * 1024, { chunked }), { status: 200, body: { length: kb * 1024 - 13 } }, `${path}, chunked: ${chunked}`);
        assert.deepEqual(await send(path, 'filter', kb * 1024 + 1, { chunked }), { status: 413, body: tooLarge }, `${path}, chunked: ${chunked}`);
      }
      assert.equal((await send(path, 'filter', kb * 1024 + 1, { login: false })).status, 401, path);
      assert.deepEqual(await neverWhole(path, ['Content-Type: application/json']), { status: 413, body: tooLarge }, path);
    }
  });

  test(`${framework}: the project's routes need a login, but those of publicRoutes`, async () => {
    const visit = async (path: string, method = 'GET') => {
      const response = await call(path, { method, auth: false });
      return [response.status, await json(response)];
    };
    const refused = [401, { error: 'unauthorized', message: 'Not logged in' }];
    assert.deepEqual(await visit('/custom/open/tea'), [200, { name: 'tea' }]);
    // Two routes match: both must be listed. However the address is written.
    for (const path of ['/custom/open/private', '/custom/open/PRIVATE', '/custom/open/priv%61te']) {
      assert.deepEqual(await visit(path), refused, path);
    }
    assert.deepEqual(await visit('/custom/open'), refused);
    assert.deepEqual(await visit('/custom/open/a/b'), refused);
    // A route for many addresses, by a pattern.
    assert.deepEqual(await visit('/custom/open/pages'), refused);
    // A route with a list of paths, or a regular expression.
    for (const name of ['export', 'all', 'report-1']) {
      assert.deepEqual(await visit(`/custom/open/${name}`), refused, name);
    }
    // Another method, another route: an encoded slash is part of :id.
    assert.deepEqual(await visit('/custom/open/tea', 'DELETE'), refused);
    assert.deepEqual(await visit('/custom/open/a%2Fb', 'DELETE'), refused);
    // An address fetch would clean before sending it: some frameworks route it as it is sent, Hono's server refuses an
    // encoded dot (400).
    for (const path of ['/custom/open/./tea', '/custom/open/%2e/tea', '/custom/open/x/../tea', '/custom/open/./tea?a=1']) {
      const answer = await sentAsIs(path);
      assert.ok([200, 400, 401].includes(answer.status), path);
      assert.doesNotMatch(answer.body, /private/, path);
    }

    assert.equal(await json(await call('/custom/open/private')), 'private');
    assert.equal(await json(await call('/custom/open/a/b')), 'private');
    assert.equal(await json(await call('/custom/open/pages')), 'private');
    for (const name of ['export', 'all', 'report-1']) {
      assert.equal(await json(await call(`/custom/open/${name}`)), 'private', name);
    }
    assert.equal(await json(await call('/custom/open/a%2Fb', { method: 'DELETE' })), 'private');
    assert.deepEqual(await json(await call('/custom/open/tea')), { name: 'tea' });
  });

  test(`${framework}: a function's methods (@method): QUERY with its JSON body, GET with its query string, 405 otherwise`, async () => {
    const queried = await call('/api/rpc/echo_filter', {
      method: 'QUERY',
      headers: { 'Content-Type': 'application/json' },
      body: '{"filter":{"open":true}}',
    });
    assert.equal(queried.status, 200);
    assert.deepEqual(await json(queried), { filter: { open: true }, n: 0 });
    const got = await call('/api/rpc/echo_n?n=3');
    assert.equal(got.status, 200);
    assert.equal(await json(got), 3);
    // Never one user's answer for another, from a cache.
    const vary = (got.headers.get('Vary') ?? '').split(/\s*,\s*/);
    for (const name of ['Cookie', 'Authorization', 'Origin']) assert.ok(vary.includes(name), `Vary: ${vary.join(', ')}`);
    assert.equal(got.headers.get('Cache-Control'), 'private');
    const refused = await call('/api/rpc/echo_n', { method: 'POST' });
    assert.equal(refused.status, 405);
    assert.equal(refused.headers.get('allow'), 'GET, HEAD');
  });

  test(`${framework}: errors and unknown paths answer the framework's JSON`, async () => {
    const answer = async (path: string) => {
      const response = await call(path);
      return [response.status, await json(response)];
    };
    assert.deepEqual(await answer('/custom/boom'), [409, { error: 'conflict', message: 'Boom' }]);
    assert.deepEqual(await answer('/api/rpc/no_such_function'), [404, { error: 'not_found', message: 'Function not found: no_such_function' }]);
    // A SQL error in the project's own route: as /api/rpc answers it, the constraint's name with it.
    assert.deepEqual(await answer('/custom/taken'), [409, { error: 'conflict', message: 'Name taken', constraint: 'things_name_key' }]);
    const [status, refused] = await answer('/custom/admin');
    assert.deepEqual([status, refused.error], [403, 'forbidden']);
    const malformed = await call('/custom/echo', { method: 'POST', headers: jsonType, body: '{"a":' });
    assert.equal(malformed.status, 400);
    if (framework === 'NestJS') {
      assert.deepEqual(await answer('/custom/busy'), [503, { statusCode: 503, error: 'Service Unavailable', message: 'Back in 5 minutes' }]);
      assert.deepEqual(await answer('/custom/crash'), [500, { statusCode: 500, message: 'Internal server error' }]);
      assert.deepEqual(await answer('/custom/nothing'), [404, { statusCode: 404, error: 'Not Found', message: 'Cannot GET /custom/nothing' }]);
      return;
    }
    assert.equal((await json(malformed)).error, 'bad_request');
    // Its status stays. The message only when the framework says that it is for the caller.
    const [busy, unavailable] = await answer('/custom/busy');
    assert.deepEqual([busy, unavailable.error], [503, 'unavailable']);
    if (process.env['UB_DEV_MODE'] !== 'true') {
      assert.equal(unavailable.message, framework === 'Hono' ? 'Back in 5 minutes' : 'Service Unavailable');
    }
    // A bug: logged, and its message only in dev mode.
    const [crashed, crash] = await answer('/custom/crash');
    assert.deepEqual([crashed, crash.error], [500, 'internal_error']);
    if (process.env['UB_DEV_MODE'] !== 'true') assert.equal(crash.message, 'Internal error');
    const [missing, unknown] = await answer('/custom/nothing');
    assert.deepEqual([missing, unknown.error], [404, 'not_found']);
  });

  test(`${framework}: a bug's route is in the log, without its query; a database lost meanwhile is a 503`, async (t) => {
    if (framework !== 'NestJS') {
      const logged = t.mock.method(console, 'error', () => {});
      const crashed = await call('/custom/crash?token=secret');
      assert.equal(crashed.status, 500);
      const number = crashed.headers.get('X-Request-Id');
      assert.equal((await json(crashed)).requestId, number);
      const [line] = logged.mock.calls.map((c) => String(c.arguments[0]).split('\n')[0]);
      assert.equal(line, `Unobase: GET /custom/crash failed (request ${number}): Error: secret detail`);
    }
    t.mock.method(console, 'warn', () => {});
    const working = call('/custom/work/20');
    for (let ended = 0; ended === 0; ) {
      const rows = await db.owner`
        SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE state = 'active' AND query LIKE '%fn.work%' AND pid <> pg_backend_pid()`;
      ended = rows.length;
    }
    const lost = await working;
    assert.deepEqual([lost.status, await json(lost)], [503, { error: 'unavailable', message: "The database doesn't answer: try again in a moment" }]);
  });

  test(`${framework}: a request no route can read is the client's mistake: no 500, nothing in the log`, async (t) => {
    const logged = t.mock.method(console, 'error', () => {});
    const raw = (request: string) =>
      new Promise<number>((resolve, reject) => {
        const socket = connect(server.port, 'localhost', () => socket.write(`${request}\r\nConnection: close\r\n\r\n`));
        let answer = '';
        socket.setTimeout(3000, () => socket.destroy(new Error(`no answer: ${request}`)));
        socket.on('data', (chunk) => (answer += String(chunk)));
        socket.on('close', () => resolve(Number(answer.split(' ')[1])));
        socket.on('error', reject);
      });
    for (const request of ['TRACE /custom/me HTTP/1.1\r\nHost: localhost', 'GET /custom/me HTTP/1.1\r\nHost: a b', 'GET //[ HTTP/1.1\r\nHost: localhost']) {
      const status = await raw(request);
      assert.ok(status >= 400 && status < 500, `${request}: ${status}`);
    }
    assert.deepEqual(logged.mock.calls.map((c) => c.arguments.map(String).join(' ')), []);
  });

  test(`${framework}: every answer has its request's number`, async () => {
    const paths = ['/custom/me', '/custom/boom', '/custom/nothing', '/custom/crash', '/api/auth/get-session', '/api/rpc/no_such_function'];
    const numbers = await Promise.all(paths.map(async (path) => (await call(path)).headers.get('X-Request-Id')));
    for (const [i, number] of numbers.entries()) assert.match(number ?? 'none', /^[0-9a-f]{12}$/, paths[i]);
    assert.equal(new Set(numbers).size, paths.length);
  });

  test(`${framework}: CORS on the framework's and the project's routes`, async () => {
    for (const path of ['/custom/me', '/api/auth/get-session']) {
      const response = await call(path, { headers: { Origin: ORIGIN } });
      assert.equal(response.status, 200, path);
      assert.equal(response.headers.get('Access-Control-Allow-Origin'), ORIGIN, path);
      assert.equal(response.headers.get('Access-Control-Allow-Credentials'), 'true', path);
    }
    const preflight = await call('/custom/me', {
      method: 'OPTIONS',
      auth: false,
      headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'GET' },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  });

  test(`${framework}: a file up and down`, async () => {
    const form = new FormData();
    form.set('file', new File(['hello file'], 'hello.txt', { type: 'text/plain' }));
    const upload = await call('/api/storage/files', { method: 'POST', body: form });
    assert.equal(upload.status, 201);
    const { id } = await json(upload);
    const download = await call(`/api/storage/files/${id}`);
    assert.equal(download.status, 200);
    const vary = download.headers.get('Vary')!.toLowerCase().split(/,\s*/);
    for (const header of ['cookie', 'authorization', 'origin']) assert.ok(vary.includes(header), header);
    assert.equal(await download.text(), 'hello file');
  });

  test(`${framework}: a file up in parts: a type of body and a method of their own`, async () => {
    const tus = { 'Tus-Resumable': '1.0.0' };
    const created = await call('/api/storage/uploads', { method: 'POST', headers: { ...tus, 'Upload-Length': '10' } });
    assert.equal(created.status, 201);
    const path = created.headers.get('Location')!;
    const headers = { ...tus, 'Upload-Offset': '0', 'Content-Type': 'application/offset+octet-stream' };
    assert.equal((await call(path, { method: 'PATCH', headers, body: 'hello file' })).status, 204);
    assert.equal((await call(path, { method: 'HEAD', headers: tus })).headers.get('Upload-Offset'), '10');
    const { id } = await json(await call(path));
    assert.equal(await (await call(`/api/storage/files/${id}`)).text(), 'hello file');
  });

  test(`${framework}: realtime (a WebSocket on the framework's server)`, async () => {
    const socket = await openSocket(server.port, { token });
    const { ready } = socket;
    assert.equal(ready.type, 'ready');
    assert.equal((await socket.join('user')).answer.type, 'joined');
    await db.owner`SELECT ub.notify_user(${ready.user.id}, 'hello')`;
    assert.equal((await socket.next()).event, 'hello');
    socket.close();
  });
}
