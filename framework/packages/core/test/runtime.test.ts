import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { type AddressInfo, createServer as createTcpServer, type Socket } from 'node:net';
import { test } from 'node:test';

import { TEST_SETTINGS as settings } from '@unobase/testing/settings';
import { createUnobase, type FeatureContext, type Sql } from '../src/index.ts';
import { createRuntime } from '../src/backend.ts';
import type { CurrentUser } from '../src/context.ts';
import { runAs } from '../src/running.ts';
import type { RouteInfo } from '../src/http/router.ts';

test('a worker can run without HTTP, with a single shutdown in reverse setup order', async () => {
  const calls: string[] = [];
  const ub = await createUnobase({
    settings,
    features: ['first', 'second'].map((name) => ({
      name,
      start() {
        calls.push(name + ' start');
      },
      ready() {
        calls.push(name + ' ready');
      },
      stop() {
        calls.push(name + ' stop');
      },
    })),
  });
  await ub.start();
  await assert.rejects(ub.start(), /already started/);
  await Promise.all([ub.close(), ub.close()]);
  assert.deepEqual(calls, ['first start', 'second start', 'first ready', 'second ready', 'second stop', 'first stop']);
  await assert.rejects(ub.start(), /closed/);
});

test('native startup validates routes, needs a server for HTTP features and unwinds on failure', async () => {
  let stopped = 0;
  const feature = {
    name: 'sockets',
    listening() {
      throw new Error('attach failed');
    },
    stop() {
      stopped++;
    },
  };
  const options = { settings, publicRoutes: ['/public'], features: [feature] };
  const make = () => createRuntime(options, () => [{ method: 'GET', path: '/public' }]);
  await assert.rejects((await createUnobase(options)).start(), /no route/);
  await assert.rejects((await make()).start(), /sockets needs the HTTP server: .*ub\.start\(server\).*docs\/get-started\/backend\.md#native-startup/);
  await assert.rejects((await make()).start(createServer()), /attach failed/);
  assert.equal(stopped, 3);
});

test("no database, when a feature first asks for it: where it was looked for, and what starts it", async () => {
  const asks = { name: 'asks', start: ({ db }: { db: { sql: Sql } }) => db.sql`SELECT 1`.then(() => {}) };
  // Nothing on the port; or Docker, which takes the connection and closes it while PostgreSQL isn't there.
  const closing = createTcpServer((socket) => socket.end()).listen(0, '127.0.0.1');
  await once(closing, 'listening');
  const { port } = closing.address() as AddressInfo;
  try {
    for (const at of ['9', String(port)]) {
      const ub = await createUnobase({ settings: { ...settings, 'db.host': '127.0.0.1', 'db.port': at }, features: [asks] });
      await assert.rejects(ub.start(), (e: Error) => {
        assert.match(e.message, new RegExp(`cannot reach PostgreSQL at 127\\.0\\.0\\.1:${at} .*unobase up`));
        return true;
      });
    }
  } finally {
    closing.close();
  }
});

for (const [what, onConnection] of [
  ['gone, its port still open (Docker)', (socket: Socket) => void socket.end()],
  ['frozen', () => {}],
] as const) test(`the database ${what} while the backend runs: said as such, not as too many calls`, async (t) => {
  const lines: string[] = [];
  t.mock.method(console, 'warn', (line: string) => void lines.push(line));
  const sockets: Socket[] = [];
  const server = createTcpServer((socket) => {
    sockets.push(socket.on('error', () => {}));
    onConnection(socket);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const feature = {
    name: 'asks',
    routes: ({ app, db }: FeatureContext) => void app.get('/api/ask', async (c) => c.json(await db.sql`SELECT 1`)),
  };
  const ub = await createUnobase({ settings: { ...settings, 'db.host': '127.0.0.1', 'db.port': String(port) }, features: [feature] });
  try {
    await ub.start();
    const { response } = await ub.handle(new Request('http://localhost/api/ask'));
    assert.deepEqual([response!.status, await response!.json()], [503, { error: 'unavailable', message: "The database doesn't answer: try again in a moment" }]);
    assert.equal(lines.length, 1, lines.join('\n'));
    assert.match(lines[0]!, new RegExp(`^Unobase: cannot reach PostgreSQL at 127\\.0\\.0\\.1:${port} .*unobase up`));
  } finally {
    await ub.close();
    for (const socket of sockets) socket.destroy();
    server.close();
  }
});

test('shutdown continues when a stop hook fails', async () => {
  let stopped = false;
  const ub = await createUnobase({
    settings,
    features: [
      {
        name: 'first',
        stop() {
          stopped = true;
        },
      },
      {
        name: 'second',
        stop() {
          throw new Error('failed');
        },
      },
    ],
  });
  await assert.rejects(ub.close(), AggregateError);
  assert.equal(stopped, true);
});

test('stop() ends streams and workers and leaves the database, which close() closes', async () => {
  const calls: string[] = [];
  const feature = (name: string, stop: () => void) => ({ name, stop });
  for (const broken of [false, true]) {
    calls.length = 0;
    const ub = await createUnobase({
      settings,
      features: [
        feature('stream', () => {
          calls.push('stream');
          if (broken) throw new Error('failed');
        }),
      ],
    });
    const closeDb = ub.db.close;
    ub.db.close = async () => {
      calls.push('database');
      await closeDb();
    };
    await ub.start();
    if (broken) await assert.rejects(ub.stop(), AggregateError);
    else await Promise.all([ub.stop(), ub.stop()]);
    assert.deepEqual(calls, ['stream']);
    assert.equal((await ub.handle(new Request('http://localhost/'))).response?.status, 503);
    if (broken) await assert.rejects(ub.close(), AggregateError);
    else await Promise.all([ub.close(), ub.close()]);
    assert.deepEqual(calls, ['stream', 'database']);
  }
});

test('a request before start(): the log says what is missing, once', async (t) => {
  const warned = t.mock.method(console, 'warn', () => {});
  const ub = await createUnobase({ settings });
  const answer = async () => (await ub.handle(new Request('http://localhost/'))).response?.status;
  assert.deepEqual([await answer(), await answer()], [503, 503]);
  const said = () => warned.mock.calls.map((call) => String(call.arguments[0])).filter((line) => line.includes('ub.start('));
  assert.equal(said().length, 1);
  // Once it stops, that is why.
  await ub.close();
  assert.equal(await answer(), 503);
  assert.equal(said().length, 1);
});

test("a route on an address the framework answers would never run: it stops the startup", async () => {
  const feature = {
    name: 'files',
    routes: ({ app }: FeatureContext) => void app.get('/api/storage/files/:id', (c) => c.json(null)).post('/api/rpc/:name', (c) => c.json(null)),
  };
  const own: RouteInfo[] = [
    // A middleware, which may come before Unobase's; another method, another address.
    { method: 'ALL', path: '*', middleware: true },
    { method: 'ALL', path: '/api/rpc/*', middleware: true },
    { method: 'POST', path: '/api/health' },
    { method: 'GET', path: '/api/storage/mine' },
    { method: 'POST', path: '/api/hello' },
    { method: 'GET', path: '/api/:page' },
  ];
  const start = async (...routes: RouteInfo[]) => {
    const ub = await createRuntime({ settings, features: [feature] }, () => [...own, ...routes]);
    try {
      await ub.start();
    } finally {
      await ub.close();
    }
  };
  await start();
  const never = (route: string) => `your route ${route} would never run: the framework answers there. Give it another path`;
  await assert.rejects(
    start({ method: 'GET', path: '/api/health' }, { method: 'ALL', path: '/api/storage/files/:file' }, { method: 'POST', path: '/api/rpc/hello' }),
    { problems: ['GET /api/health', 'ALL /api/storage/files/:file', 'POST /api/rpc/hello'].map(never) },
  );
});

test('who is calling, in the words of SQL: isAuthenticated, isAnonymous, hasRole; requireRole refuses with the same answer', async () => {
  const ub = await createUnobase({ settings });
  try {
    const user = { id: '7b0c1a52-3f1e-4c55-9a59-2f7f4b0f6a01', email: 'ada@example.com', emailVerified: true, name: 'Ada', image: null, roles: ['moderator'], twoFactor: false };
    const as = (user: CurrentUser | null, work: () => void) =>
      runAs({ pool: ub.db.sql, state: { user, tokenRoles: null, twoFactorPassed: user !== null, twoFactorMissing: false }, transaction: ub.db.transaction }, work);
    as(user, () => {
      assert.deepEqual([ub.isAuthenticated(), ub.isAnonymous(), ub.hasRole('moderator'), ub.hasRole('admin'), ub.twoFactor()], [true, false, true, false, true]);
      // TypeScript knows it too: no `!` or `?.` on the user after isAuthenticated(), and still so after asking for roles.
      assert.equal(ub.isAuthenticated() && ub.user.id, user.id);
      assert.equal(ub.isAuthenticated() && !(ub.hasRole('admin') || ub.hasRole('agent')) && ub.user.id, user.id);
      assert.equal(ub.requireRole('moderator').id, user.id);
      assert.throws(() => ub.requireRole('admin'), { status: 403, message: 'This needs the admin role' });
    });
    as(null, () => {
      assert.deepEqual([ub.user, ub.isAuthenticated(), ub.isAnonymous(), ub.hasRole('moderator'), ub.twoFactor()], [null, false, true, false, false]);
      assert.throws(() => ub.requireRole('moderator'), { status: 401 });
    });
    // Another backend's request, in the same process, isn't this one's.
    const other = await createUnobase({ settings });
    as(user, () => assert.throws(() => other.user, /ub\.user outside a request/));
    await other.close();
  } finally {
    await ub.close();
  }
});

test('close during startup waits for hooks and requests stay unavailable', async () => {
  const calls: string[] = [];
  const ub = await createUnobase({
    settings,
    features: [
      {
        name: 'slow',
        async start() {
          await new Promise((resolve) => setImmediate(resolve));
          calls.push('started');
        },
        stop() {
          calls.push('stopped');
        },
      },
    ],
  });
  const start = ub.start();
  const close = ub.close();
  await assert.rejects(start, /closed during startup/);
  await close;
  assert.deepEqual(calls, ['started', 'stopped']);
  assert.equal((await ub.handle(new Request('http://localhost/'))).response?.status, 503);
});
