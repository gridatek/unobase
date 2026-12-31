/**
 * The number of a request, in its answer and in the log (docs/get-started/backend.md, "The error a user tells you
 * about"): from what a user reads on their screen to the line that says why. Needs Docker.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { auth } from '@unobase/auth';
import type { Unobase } from '@unobase/core';
import { jobs } from '@unobase/jobs';
import { rpc } from '@unobase/rpc';
import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';
import { requestId as honoRequestId } from 'hono/request-id';

let db: Database;
let server: RunningServer;
let ub: Unobase;
let atStartup: string | null;
let inJob: Promise<string | null>;

const NUMBER = /^[0-9a-f]{12}$/;

before(async () => {
  db = await startDatabase();
  await db.owner.unsafe(`
    CREATE FUNCTION fn.broken() RETURNS integer LANGUAGE sql VOLATILE AS $$ SELECT 1 / 0 $$;
    CREATE FUNCTION fn.slow() RETURNS void LANGUAGE sql VOLATILE AS $$ SELECT pg_sleep(5) $$;
    CREATE FUNCTION fn.refused() RETURNS void LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Out of stock'; END $$;
    COMMENT ON FUNCTION fn.broken() IS '@public';
    COMMENT ON FUNCTION fn.slow() IS '@public';
    COMMENT ON FUNCTION fn.refused() IS '@public';`);
  let ran: (id: string | null) => void;
  inJob = new Promise((resolve) => (ran = resolve));
  server = await start({
    env: { ...db.env(), 'backend.function-timeout-seconds': '1' },
    features: [auth(), rpc(), jobs({ handlers: { look: async () => ran(ub.requestId()) } })],
    publicRoutes: ['/shop/bug', '/shop/slow', '/shop/number'],
    configure: (app, backend) => {
      ub = backend;
      atStartup = ub.requestId();
      app.get('/shop/bug', () => {
        throw new Error('no price');
      });
      app.get('/shop/slow', async (c) => c.json(await ub.db.transaction((sql) => sql`SELECT pg_sleep(5)`)));
      app.use('/shop/number', honoRequestId());
      app.post('/shop/number', async (c) => {
        const before = ub.requestId();
        await c.req.json();
        await ub.db.transaction((sql) => sql`SELECT 1`);
        await ub.enqueueJob('look', {});
        return c.json([before, ub.requestId()]);
      });
    },
  });
});

after(async () => {
  await server?.close();
  await db?.stop();
});

const call = (path: string, { headers = {}, ...init }: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
  fetch(`http://localhost:${server.port}${path}`, { ...init, headers: { 'Content-Type': 'application/json', Origin: server.config.appUrl, ...headers } });
const fn = (name: string) => call(`/api/rpc/${name}`, { method: 'POST', body: '{}' });

/** The first line of all that the backend writes while `work` runs. */
async function logged(work: () => Promise<unknown>): Promise<string[]> {
  const { warn, error } = console;
  const lines: string[] = [];
  console.warn = console.error = (...args: unknown[]) => void lines.push(args.map(String).join(' ').split('\n')[0]!);
  try {
    await work();
  } finally {
    Object.assign(console, { warn, error });
  }
  return lines;
}

test('every answer has a number, a new one each time', async () => {
  const answers = await Promise.all([
    call('/api/health'),
    fn('hello'),
    fn('no_such_function'),
    fn('list_my_projects'), // 401
    call('/api/auth/get-session'),
    call('/shop/bug'),
    call('/nowhere'),
  ]);
  const numbers = answers.map((response) => response.headers.get('X-Request-Id') ?? 'none');
  for (const number of numbers) assert.match(number, NUMBER);
  assert.equal(new Set(numbers).size, answers.length);
});

test('what the log says more of: the same number in the answer, its header and the line', async () => {
  const expected: [path: string, line: (number: string) => string][] = [
    ['/api/rpc/broken', (n) => `Unobase: POST /api/rpc/broken failed (request ${n}): PostgresError: division by zero (22012)`],
    ['/shop/bug', (n) => `Unobase: GET /shop/bug failed (request ${n}): Error: no price`],
    ['/api/rpc/slow', (n) => `Unobase: fn.slow (request ${n}) took more than 1 second (backend.function-timeout-seconds)`],
    ['/shop/slow', (n) => `Unobase: GET /shop/slow (request ${n}): a query took too long and was stopped`],
  ];
  for (const [path, line] of expected) {
    let answer: { requestId?: string } = {};
    let header: string | null = null;
    const lines = await logged(async () => {
      const response = await (path.startsWith('/api/rpc/') ? fn(path.slice('/api/rpc/'.length)) : call(path));
      answer = (await response.json()) as typeof answer;
      header = response.headers.get('X-Request-Id');
    });
    assert.match(answer.requestId ?? 'none', NUMBER, path);
    assert.equal(answer.requestId, header, path);
    assert.ok(lines[0]?.startsWith(line(header!)), `${path}: ${lines.join('\n')}`);
  }
});

test('an answer that says it all has none in its body: the log has no line for it', async () => {
  const lines = await logged(async () => {
    assert.deepEqual(await (await fn('refused')).json(), { error: 'function_error', message: 'Out of stock' });
    assert.deepEqual(await (await fn('no_such_function')).json(), { error: 'not_found', message: 'Function not found: no_such_function' });
  });
  assert.deepEqual(lines, []);
});

test("the number a proxy gave is the request's, when it looks like one", async () => {
  const given = async (id: string) => {
    let answer: { requestId?: string } = {};
    const [line] = await logged(async () => {
      answer = (await (await call('/shop/bug', { headers: { 'X-Request-Id': id } })).json()) as typeof answer;
    });
    assert.ok(line?.includes(`(request ${answer.requestId})`), line);
    return answer.requestId!;
  };
  for (const id of ['6f1b2f3e', '9f1c4f3e-3c1b-4c57-8a43-0f2a1a5d7c11', 'Root=1-67891233-abcdef012345678912345678', 'a+b/c:d_e.f=', 'x'.repeat(128)]) {
    assert.equal(await given(id), id);
  }
  for (const id of ['', 'short', 'x'.repeat(129), 'two words', '12345678) failed: Error (', 'é'.repeat(8), '<script>alert(1)</script>']) {
    assert.match(await given(id), NUMBER, id);
  }
});

test("ub.requestId(): for the project's own lines; null outside a request, and in a job", async () => {
  const response = await call('/shop/number', { method: 'POST', body: '{}' });
  // Hono's own middleware gives another one: the answer has the log's.
  const number = response.headers.get('X-Request-Id')!;
  assert.match(number, NUMBER);
  assert.deepEqual(await response.json(), [number, number]);
  assert.deepEqual([atStartup, ub.requestId(), await inJob], [null, null, null]);
});

test("Better Auth's own lines have it too", async () => {
  await db.owner.unsafe(`
    CREATE FUNCTION public.no_accounts() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM 1 / 0; RETURN NEW; END $$;
    CREATE TRIGGER no_accounts BEFORE INSERT ON ub.users FOR EACH ROW EXECUTE FUNCTION public.no_accounts()`);
  try {
    let response!: Response;
    const lines = await logged(async () => {
      response = await call('/api/auth/sign-up/email', {
        method: 'POST',
        body: JSON.stringify({ email: 'ada@example.com', password: 'correct-horse-battery', name: 'Ada' }),
      });
    });
    assert.ok(response.status >= 400, String(response.status));
    const number = response.headers.get('X-Request-Id');
    assert.ok(lines.length > 0 && lines.every((line) => line.includes(`(request ${number})`)), `${number}: ${lines.join('\n')}`);
  } finally {
    await db.owner.unsafe('DROP TRIGGER no_accounts ON ub.users; DROP FUNCTION public.no_accounts()');
  }
});
