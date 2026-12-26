/**
 * One scenario for every framework adapter (docs/get-started/backend.md, "Frameworks"): the framework's routes answer through the
 * adapter, and the project's routes, in the framework's own app, get who is calling, the CORS headers, their bodies and
 * the framework's errors. Each adapter's test gives its app with the same project routes:
 *
 * - `GET /custom/me`: `{ email }` of `requireUser`;
 * - `POST /custom/echo`: `{ email, body }`, the JSON body read by the framework itself;
 * - `POST /custom/import`: `{ length }` of the body's `text`, whose framework's limit is raised to 200 KB;
 * - `POST /api/rpc/hello`: `"Hello from <framework>"`, replacing the SQL function;
 * - `POST /api/rpc/closed`: `"closed"`, not in `publicRoutes`;
 * - `GET /custom/open/private`: `"private"`, not in `publicRoutes`, though `/custom/open/:name` matches it too;
 * - `GET /custom/open/:name`: `{ name }`, in `publicRoutes`;
 * - `GET /custom/open/:group/:item` and `DELETE /custom/:kind/:id`: `"private"`, not in `publicRoutes`;
 * - `GET /custom/open/export`, `/custom/open/all` (one route with a list of paths, where the framework has them) and
 *   `/custom/open/report-1` (a regular expression, likewise): `"private"`, not in `publicRoutes`;
 * - `GET /custom/open/pages` and every address that starts with it: `"private"`, not in `publicRoutes`;
 * - `GET /custom/boom`: throws `new ApiError(409, 'conflict', 'Boom')`;
 * - `GET /custom/taken`: calls `fn.taken()` in the caller's transaction, which raises a unique violation;
 * - `GET /custom/admin`: `"admin"`, behind the framework's role check for `admin`;
 * - `GET /custom/crash`: throws `new Error('secret detail')`;
 * - `GET /custom/who`: `{ id }`, `ub.user_id()` in the caller's transaction, in `publicRoutes`;
 * - `GET /custom/nested`: `{ same }`, whether a transaction in another one is the same (`nestedTransactions`);
 * - `GET` and `POST /custom/work/:seconds`: `fn.work(seconds)` in the caller's transaction;
 * - `POST /custom/plain`: `{ body }`, JSON read by the framework itself, that openapi.yaml doesn't describe;
 * - `GET /custom/busy`: a 503 as the framework writes it, with the message `Back in 5 minutes`;
 * - `GET /api/rpc/shelf`: `"shelf"`, a function only in code.
 *
 * Errors and unknown paths go through the adapter's own handlers (`unobaseErrorHandler`, `unobaseNotFoundHandler`). The
 * NestJS module answers an `ApiError` and PostgreSQL's errors; bugs and unknown paths are Nest's.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { Agent, request as httpRequest, type RequestOptions } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { gzipSync } from 'node:zlib';

import { auth } from '@unobase/auth';
import { openapi } from '@unobase/openapi';
import { realtime } from '@unobase/realtime';
import { rpc } from '@unobase/rpc';
import { storage } from '@unobase/storage';
import type { RequestDb, UnobaseOptions } from '@unobase/core';
import type { TestServer } from './server.ts';
import type { Database } from './database.ts';

const ORIGIN = 'https://app.example.com';

/** The project's openapi.yaml: what `POST /custom/echo` and `GET /custom/open/:group/:item` accept; two limits of their own. */
const SPEC = `
paths:
  /custom/echo:
    post:
      operationId: echo
      requestBody:
        content:
          application/json:
            schema:
              type: object
              properties: { a: { type: array, items: { type: integer } }, text: { type: string } }
              additionalProperties: false
      responses: { '200': { description: ok } }
  /custom/import:
    post:
      operationId: import
      x-max-body-size-kb: 200
      requestBody: { required: true, content: { application/json: { schema: { type: object, properties: { text: { type: string } } } } } }
      responses: { '200': { description: ok } }
  /api/rpc/closed:
    post:
      tags: [functions]
      operationId: closed
      x-max-body-size-kb: 1
      requestBody: { content: { application/json: { schema: { type: object, properties: { text: { type: string } } } } } }
      responses: { '200': { description: ok } }
  /custom/open/last/{item}:
    get: { operationId: lastItem, responses: { '200': { description: ok } } }
  /custom/open/{group}/{item}:
    get:
      operationId: item
      parameters:
        - { name: group, in: path, required: true, schema: { type: string, pattern: '^[a-z]+$' } }
        - { name: n, in: query, schema: { type: integer } }
      responses: { '200': { description: ok } }
`;

/** `GET /custom/nested`: a service that opens a transaction, called by another one from its own. */
export function nestedTransactions(db: RequestDb): Promise<{ same: boolean }> {
  return db.transaction(async (sql) => {
    // Long enough for every request of the test to hold its connection.
    const [outer] = await sql`SELECT pg_current_xact_id()::text AS id, pg_sleep(0.3)`;
    const [inner] = await db.transaction((again) => again`SELECT pg_current_xact_id()::text AS id`);
    return { same: outer!.id === inner!.id };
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
      CREATE FUNCTION fn.routed() RETURNS text LANGUAGE sql AS $$ SELECT 'sql' $$;
      COMMENT ON FUNCTION fn.routed() IS '@public';
      CREATE FUNCTION fn.slow() RETURNS void LANGUAGE sql AS $$ SELECT pg_sleep(20) $$;
      CREATE TABLE public.finished (seconds integer);
      CREATE FUNCTION fn.work(seconds integer) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$
        BEGIN PERFORM pg_sleep(seconds); INSERT INTO public.finished VALUES (seconds); END $$;
      CREATE FUNCTION fn.taken() RETURNS void LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'Name taken' USING ERRCODE = 'unique_violation', CONSTRAINT = 'things_name_key'; END $$;`);
    storageDir = mkdtempSync(join(tmpdir(), 'unobase-frameworks-'));
    writeFileSync(join(storageDir, 'openapi.yaml'), SPEC);
    server = await serveApp({
      settings: {
        ...db.env(),
        'backend.port': '0',
        'backend.max-body-size-kb': '80',
        'backend.function-timeout-seconds': '3',
        'storage.max-file-size-mb': '1',
        'storage.local.path': join(storageDir, 'files'),
        'cors-origins': ORIGIN,
        'openapi.file': join(storageDir, 'openapi.yaml'),
      },
      features: [auth(), rpc(), storage(), realtime(), openapi()],
      publicRoutes: ['/api/rpc/hello', '/custom/open/:name', '/custom/who'],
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

  /** The status of a request sent in one packet: its body is there before anything reads it. */
  const inOnePacket = (headers: string[], body: string) =>
    new Promise<number>((resolve, reject) => {
      const socket = connect(server.port, 'localhost', () => {
        const lines = ['POST /custom/echo HTTP/1.1', 'Host: localhost', `Authorization: Bearer ${token}`];
        socket.write([...lines, 'Content-Type: application/json', 'Connection: close', ...headers, '', body].join('\r\n'));
      });
      let answer = '';
      socket.setTimeout(3000, () => socket.destroy(new Error(`no answer: ${headers.join(', ')} ${JSON.stringify(body)}`)));
      socket.on('data', (chunk) => (answer += String(chunk)));
      socket.on('end', () => resolve(Number(answer.split(' ')[1])));
      socket.on('error', reject);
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

  test(`${framework}: the project's route reads its own body`, async () => {
    const echo = await call('/custom/echo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ a: [1, 2] }),
    });
    assert.equal(echo.status, 200);
    assert.deepEqual((await json(echo)).body, { a: [1, 2] });
  });

  test(`${framework}: a body is checked against openapi.yaml, then the route reads it whole`, async () => {
    const echo = (body: string | ReadableStream) =>
      call('/custom/echo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        duplex: 'half',
      } as RequestInit);
    const refused = async (body: string, error: string, message: string) => {
      const response = await echo(body);
      assert.deepEqual([response.status, await json(response)], [400, { error, message }], body);
    };
    await refused('{"a":["x"]}', 'invalid_input', 'a.0 must be integer');
    await refused('{"b":1}', 'unknown_argument', 'Unknown argument(s): b');
    await refused('{"a":', 'invalid_input', 'invalid input syntax for type json');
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

    // However the address is written: if the route answers there, its arguments are checked.
    const post = { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } };
    for (const path of ['/CUSTOM/Echo', '/custom/echo/', '/custom/%65cho', '/custom/./echo', '/custom/x/../echo', '/custom/echo?a=1', '/custom/echo#x', '/custom/echo#x?y', '/custom\\echo#x']) {
      const answer = await sentAsIs(path, post, '{"a":["x"]}');
      assert.ok([400, 404].includes(answer.status), `${path}: ${answer.status} ${answer.body}`);
    }
    // Cleaned, it is another route's address: `.` would be a group that nobody checked.
    for (const path of ['/custom/open/./b', '/custom/open/B2/b', '/custom/open/x/../b']) {
      assert.doesNotMatch((await sentAsIs(path, { headers: post.headers })).body, /private/, path);
    }
    assert.match((await sentAsIs('/custom/open/a/b?n=1', { headers: post.headers })).body, /private/);
    // Another case, or an encoded letter: `last` for one framework, a group for another.
    for (const path of ['/custom/open/LAST/b', '/custom/open/l%61st/b', '/CUSTOM/open/l%61st/b']) {
      const answer = await sentAsIs(path, { headers: post.headers });
      assert.ok([400, 404].includes(answer.status), `${path}: ${answer.status} ${answer.body}`);
    }
    // After a `#`, `n` is seen by some frameworks only (Hono: arguments.it.ts of the openapi feature).
    if (framework !== 'Hono') {
      assert.equal((await sentAsIs('/custom/open/a/b?a=1#&n=x', { headers: post.headers })).status, 400);
    }
    // A body the framework would read otherwise than the check: as a form, with another charset, compressed.
    const utf7 = '{"a":[1],"text":"+ACIALAAi-b+ACIAOgAi-c"}';
    const others: [Record<string, string | string[]>, string | Buffer][] = [
      // Two headers: Node gives the framework the first one.
      [{ 'Content-Type': ['application/x-www-form-urlencoded', 'x+json'] }, '{"text":"x&a=1&role=admin&z="}'],
      [{ 'Content-Type': ['application/json', 'application/x-www-form-urlencoded'] }, '{"a":[1]}'],
      [{ 'Content-Type': 'application/x-www-form-urlencoded' }, '{"text":"x&a=1&role=admin&z="}'],
      [{ 'Content-Type': 'application/json; charset=utf-7' }, utf7],
      [{ 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }, gzipSync('{"a":[1]}')],
      [{ 'Content-Type': 'text/plain' }, '{"a":[1]}'],
    ];
    for (const [headers, body] of others) {
      const answer = await sentAsIs('/custom/echo', { method: 'POST', headers: { ...post.headers, ...headers } }, body);
      assert.equal(answer.status, 415, `${JSON.stringify(headers)}: ${answer.body}`);
      assert.equal(JSON.parse(answer.body).error, 'unsupported_type');
    }
    for (const type of ['application/json; charset=utf-8', 'application/json;charset="UTF-8"']) {
      const headers = { ...post.headers, 'Content-Type': type };
      assert.equal((await sentAsIs('/custom/echo', { method: 'POST', headers }, '{"a":[1]}')).status, 200, type);
    }
    // A chunked body with nothing in it: the route still gets its end, and answers.
    const chunked = { ...post, headers: { ...post.headers, 'Transfer-Encoding': 'chunked' } };
    assert.ok((await sentAsIs('/custom/echo', chunked)).status > 0);
    assert.equal((await sentAsIs('/custom/echo', chunked, '{"a":[1]}')).status, 200);
    // The same bodies, already there when the check looks at them.
    const chunks = 'Transfer-Encoding: chunked';
    // No body for the check, as it is optional. Then Express leaves it out, the others read it as JSON, which it isn't.
    const empty = { Express: 200, NestJS: 200, Fastify: 400, Hono: 400 }[framework];
    for (let i = 0; i < 10; i++) {
      assert.equal(await inOnePacket([chunks], '9\r\n{"a":[1]}\r\n0\r\n\r\n'), 200);
      assert.equal(await inOnePacket(['Content-Length: 9'], '{"a":[1]}'), 200);
      assert.equal(await inOnePacket(['Content-Length: 9'], '{"a":"x"}'), 400);
      assert.equal(await inOnePacket([chunks], '0\r\n\r\n'), empty);
    }
    // A client gone before the end of its body, then another.
    await new Promise<void>((resolve) => {
      const headers = { ...post.headers, 'Content-Length': 100 };
      const req = httpRequest({ host: 'localhost', port: server.port, path: '/custom/echo', method: 'POST', headers });
      req.on('error', () => resolve());
      req.write('{"a":', () => setTimeout(() => req.destroy(new Error('gone')), 20));
    });
    assert.equal((await echo('{"a":[1]}')).status, 200);
  });

  test(`${framework}: a body over backend.max-body-size-kb is refused: SQL functions, described routes, logins`, async () => {
    const max = 80 * 1024;
    const tooLarge = { error: 'payload_too_large', message: 'The request body is too large (at most 80 KB)' };
    for (const chunked of [false, true]) {
      // The same in SQL (echo_filter) and in Node (echo).
      const [node, sql] = [await send('/custom/echo', 'text', max, { chunked }), await send('/api/rpc/echo_filter', 'filter', max, { chunked })];
      assert.deepEqual([node.status, node.body.body.text.length], [200, max - 11], `chunked: ${chunked}`);
      assert.deepEqual([sql.status, sql.body.filter.length], [200, max - 13], `chunked: ${chunked}`);
      for (const [path, field] of [['/custom/echo', 'text'], ['/api/rpc/echo_filter', 'filter']] as const) {
        assert.deepEqual(await send(path, field, max + 1, { chunked }), { status: 413, body: tooLarge }, `${path}, chunked: ${chunked}`);
        // A visitor: the login first.
        assert.equal((await send(path, field, max + 1, { chunked, login: false })).status, 401, path);
      }
      // Open to everyone: the framework's own, and the login library's.
      for (const path of ['/api/auth/sign-in/email', '/api/auth/sign-up/email', '/api/auth/sign-in/social']) {
        assert.deepEqual(await send(path, 'email', max + 1, { chunked, login: false }), { status: 413, body: tooLarge }, `${path}, chunked: ${chunked}`);
      }
    }
    // Answered without waiting for the end of the body.
    for (const path of ['/custom/echo', '/api/rpc/echo_filter', '/api/auth/sign-in/email', '/api/auth/sign-in/social']) {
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
      for (const path of ['/custom/echo', '/api/rpc/echo_filter', '/api/auth/sign-in/email']) {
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
    assert.match(warned.mock.calls.map((c) => String(c.arguments[0])).join('\n'), /fn\.work.*backend\.function-timeout-seconds/s);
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

  test(`${framework}: a limit of its own, larger or smaller: @max-body-size-kb in SQL, x-max-body-size-kb in openapi.yaml`, async () => {
    const routes = [
      ['/custom/import', 'text', 200],
      ['/api/rpc/import_filter', 'filter', 200],
      ['/api/rpc/closed', 'text', 1],
      ['/api/rpc/small_filter', 'filter', 1],
    ] as const;
    for (const [path, field, kb] of routes) {
      const tooLarge = { error: 'payload_too_large', message: `The request body is too large (at most ${kb} KB)` };
      for (const chunked of [false, true]) {
        const { status, body } = await send(path, field, kb * 1024, { chunked });
        assert.equal(status, 200, `${path}, chunked: ${chunked}: ${JSON.stringify(body)}`);
        if (path !== '/api/rpc/closed') assert.deepEqual(body, { length: kb * 1024 - field.length - 7 }, path);
        assert.deepEqual(await send(path, field, kb * 1024 + 1, { chunked }), { status: 413, body: tooLarge }, `${path}, chunked: ${chunked}`);
      }
      assert.equal((await send(path, field, kb * 1024 + 1, { login: false })).status, 401, path);
      assert.deepEqual(await neverWhole(path, ['Content-Type: application/json']), { status: 413, body: tooLarge }, path);
    }
  });

  test(`${framework}: a project route replaces an SQL function; other functions are the rpc feature's`, async () => {
    const hello = await call('/api/rpc/hello', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"name":"x"}',
    });
    assert.equal(await json(hello), `Hello from ${framework}`);
    // A GET, as the function's was: never one user's answer for another, from a cache.
    const shelf = await call('/api/rpc/shelf');
    assert.equal(await json(shelf), 'shelf');
    const vary = (shelf.headers.get('Vary') ?? '').split(/\s*,\s*/);
    for (const name of ['Cookie', 'Authorization', 'Origin']) assert.ok(vary.includes(name), `Vary: ${vary.join(', ')}`);
    assert.equal(shelf.headers.get('Cache-Control'), 'private');
    const missing = await call('/api/rpc/no_such_function', { method: 'POST' });
    assert.equal(missing.status, 404);
    assert.match((await json(missing)).message, /Function not found/);
  });

  test(`${framework}: the project's routes need a login, but those of publicRoutes`, async () => {
    const visit = async (path: string, method = 'GET') => {
      const response = await call(path, { method, auth: false });
      return [response.status, await json(response)];
    };
    const refused = [401, { error: 'unauthorized', message: 'Not logged in' }];
    assert.deepEqual(await visit('/api/rpc/hello', 'POST'), [200, `Hello from ${framework}`]);
    assert.deepEqual(await visit('/custom/open/tea'), [200, { name: 'tea' }]);
    assert.deepEqual(await visit('/api/rpc/closed', 'POST'), refused);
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

    assert.equal(await json(await call('/api/rpc/closed', { method: 'POST' })), 'closed');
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
    // A SQL error in the project's own route: as /api/rpc answers it, the constraint's name with it.
    assert.deepEqual(await answer('/custom/taken'), [409, { error: 'conflict', message: 'Name taken', constraint: 'things_name_key' }]);
    const [status, refused] = await answer('/custom/admin');
    assert.deepEqual([status, refused.error], [403, 'forbidden']);
    const malformed = await call('/custom/plain', { method: 'POST', headers: jsonType, body: '{"a":' });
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
      assert.equal((await call('/custom/crash?token=secret')).status, 500);
      const [line] = logged.mock.calls.map((c) => String(c.arguments[0]).split('\n')[0]);
      assert.equal(line, 'Unobase: GET /custom/crash failed: Error: secret detail');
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
    assert.equal(await download.text(), 'hello file');
  });

  test(`${framework}: realtime events stream (Server-Sent Events)`, async () => {
    const aborts = new AbortController();
    const response = await call('/api/realtime/events', { signal: aborts.signal });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('Content-Type') ?? '', /text\/event-stream/);
    // A compressing middleware (Express's compression) would keep the events until its buffer is full.
    assert.match(response.headers.get('Cache-Control') ?? '', /no-transform/);
    const reader = response.body!.getReader();
    let text = '';
    while (!text.includes('event: ready')) {
      const { done, value } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    assert.match(text, /retry: 2000/);
    assert.match(text, /event: ready/);
    aborts.abort();
    await reader.cancel().catch(() => {});
  });

  test(`${framework}: live channels (WebSocket on the framework's server)`, async () => {
    const socket = new WebSocket(`ws://localhost:${server.port}/api/realtime/socket`);
    const first = await new Promise<unknown>((resolve, reject) => {
      socket.addEventListener('open', () => socket.send(JSON.stringify({ type: 'auth', token })));
      socket.addEventListener('message', (event) => resolve(JSON.parse(String(event.data))));
      socket.addEventListener('error', () => reject(new Error('WebSocket error')));
    });
    socket.close();
    assert.equal((first as { type: string }).type, 'ready');
  });
}
