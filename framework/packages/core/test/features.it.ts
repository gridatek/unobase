/**
 * A backend with only some features (docs/get-started/backend.md, "Features"). Needs Docker.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';

import { type Database, ownAuthority, type RunningServer, start, startDatabase, type StartOptions } from '@unobase/testing';

import { auth } from '../../auth/src/index.ts';
import { email } from '../../email/src/index.ts';
import { createUnobase } from '../src/index.ts';
import { jobs } from '../../jobs/src/index.ts';
import { rpc } from '../../rpc/src/index.ts';

let db: Database;
let rpcOnly: RunningServer;
let withAuth: RunningServer;

before(async () => {
  db = await startDatabase();
  // No auth feature: no secret needed.
  const { 'auth.secret': _secret, ...env } = db.env();
  rpcOnly = await start({
    env: { ...env, 'apps.api.port': '0' },
    features: [rpc()],
    configure: (app, ub) => {
      app.get('/api/ping', (c) => c.json('pong'));
      app.get('/api/me', (c) => c.json(ub.getCurrentUserOrThrow().email));
    },
  });
  withAuth = await start({
    env: { ...db.env(), 'apps.api.port': '0' },
    features: [auth(), rpc()],
    configure: (app) => {
      app.get('/api/ping', (c) => c.json('pong'));
    },
  });
});

after(async () => {
  await rpcOnly?.close();
  await withAuth?.close();
  await db?.stop();
});

const call = (server: RunningServer, path: string, init: RequestInit = {}) =>
  fetch(`http://localhost:${server.port}${path}`, init);
const rpcCall = (server: RunningServer, headers: Record<string, string> = {}) =>
  call(server, '/api/rpc/hello', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ name: 'features' }),
  });

test('without auth: every request is anonymous, the routes decide', async () => {
  assert.equal((await call(rpcOnly, '/api/health')).status, 200);
  const hello = await rpcCall(rpcOnly);
  assert.equal(hello.status, 200);
  assert.equal(await hello.json(), 'Hello, features!');
  // Nobody can log in, so no function asks for it: each decides.
  const projects = await call(rpcOnly, '/api/rpc/list_my_projects', { method: 'POST' });
  assert.equal(projects.status, 200);
  assert.deepEqual(await projects.json(), []);
  // No access rule: a project route is reached anonymously, and getCurrentUserOrThrow still refuses.
  assert.equal(await (await call(rpcOnly, '/api/ping')).json(), 'pong');
  assert.equal((await call(rpcOnly, '/api/me')).status, 401);
  // No other feature: their paths don't exist.
  for (const path of ['/api/auth/sign-in/email', '/api/auth/get-session', '/api/storage/files', '/api/realtime/socket', '/api/admin/overview']) {
    assert.equal((await call(rpcOnly, path)).status, 404, path);
  }
  // A token means nothing without auth: refused, so a client knows.
  assert.equal((await rpcCall(rpcOnly, { Authorization: 'Bearer not-a-session' })).status, 401);
  // Only the features' parts on the backend.
  assert.ok(rpcOnly.functions);
  assert.equal(rpcOnly.jobs, undefined);
  assert.equal(rpcOnly.storage, undefined);
});

test('with auth: the access rule, and only the chosen features', async () => {
  assert.equal((await call(withAuth, '/api/ping')).status, 401);
  assert.equal((await call(withAuth, '/api/rpc/list_my_projects', { method: 'POST' })).status, 401);
  assert.equal((await rpcCall(withAuth)).status, 200);
  const signup = await call(withAuth, '/api/auth/sign-up/email', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `features-${randomUUID()}@example.com`, password: 'correct-horse-battery', name: '' }),
  });
  assert.equal(signup.status, 200);
  const token = signup.headers.get('set-auth-token')!;
  const headers = { Authorization: `Bearer ${token}` };
  assert.equal(await (await call(withAuth, '/api/ping', { headers })).json(), 'pong');
  assert.equal((await call(withAuth, '/api/storage/files', { headers })).status, 404);
  assert.equal((await rpcCall(withAuth, headers)).status, 200);
});

test('publicRoutes: each must be a route of the project, never one of the framework; said in the log', async () => {
  const run = (publicRoutes: string[], configure?: StartOptions['configure']) =>
    start({ env: db.env(), features: [auth(), rpc()], publicRoutes, configure });
  await assert.rejects(run(['/api/nothing']), /publicRoutes: "\/api\/nothing" is no route of this backend/);
  // As its route writes it.
  await assert.rejects(
    run(['/api/items/:id'], (app) => void app.get('/api/items/:item', (c) => c.json(1))),
    /publicRoutes: "\/api\/items\/:id" is no route of this backend \(its routes: \/api\/items\/:item\)/,
  );

  // A route for every address, not listed, would answer in its place: visitors would get a 401, and the log would lie.
  await assert.rejects(
    run(['/api/items/:id'], (app) => {
      app.get('/api/items/:id', (c) => c.json(1));
      app.get('*', (c) => c.json('page'));
    }),
    /publicRoutes: "\/api\/items\/:id" would stay closed: GET \/\* answers it too, and needs a login/,
  );

  const lines: string[] = [];
  const log = console.log;
  console.log = (...args: unknown[]) => void lines.push(args.join(' '));
  let server: RunningServer;
  try {
    // A pattern that matches the framework's paths too: they keep their own rule.
    server = await run(['/:area/:name'], (app) => void app.get('/:area/:name', (c) => c.json(c.req.param('name'))));
  } finally {
    console.log = log;
  }
  try {
    assert.ok(lines.includes('Unobase: routes without a login: [/:area/:name]'), lines.join('\n'));
    assert.equal(await (await call(server, '/shop/tea')).json(), 'tea');
    for (const path of ['/api/storage/files', '/api/rpc/list_my_projects']) {
      assert.equal((await call(server, path)).status, 401, path);
    }
  } finally {
    await server.close();
  }
});

test('publicRoutes without auth: nobody can log in, so no route closes another', async () => {
  const { 'auth.secret': _secret, ...env } = db.env();
  const server = await start({
    env: { ...env, 'apps.api.port': '0' },
    features: [rpc()],
    publicRoutes: ['/api/items'],
    configure: (app) => {
      app.get('/api/items', (c) => c.json('items'));
      app.get('*', (c) => c.json('page'));
    },
  });
  try {
    assert.equal(await (await call(server, '/api/items')).json(), 'items');
    assert.equal(await (await call(server, '/api/other')).json(), 'page');
  } finally {
    await server.close();
  }
});

test('publicRoutes by method: a GET route for every address leaves a POST open', async () => {
  const server = await start({
    env: db.env(),
    features: [auth(), rpc()],
    publicRoutes: ['/api/webhook'],
    configure: (app) => {
      app.post('/api/webhook', (c) => c.json('received'));
      app.get('/pages/*', (c) => c.json('page'));
      app.get('/api/*', (c) => c.json('page'));
    },
  });
  try {
    const post = { method: 'POST' };
    assert.equal(await (await call(server, '/api/webhook', post)).json(), 'received');
    assert.equal((await call(server, '/api/webhook')).status, 401);
    assert.equal((await call(server, '/api/webhook', { method: 'HEAD' })).status, 401);
  } finally {
    await server.close();
  }
});

test('/api/rpc is for the SQL functions: a route written there stops the startup', async () => {
  const run = (options: Pick<StartOptions, 'configure' | 'publicRoutes'>) => start({ env: db.env(), features: [auth(), rpc()], ...options });
  // Whether a SQL function has this name or not.
  await assert.rejects(
    run({
      configure: (app) => {
        app.post('/api/rpc/hello', (c) => c.json('from Node'));
        app.all('/api/rpc/only_in_node', (c) => c.json('from Node'));
      },
    }),
    (e: Error) => ['POST /api/rpc/hello', 'ALL /api/rpc/only_in_node'].every((route) => e.message.includes(`your route ${route} would never run`)),
  );
  await assert.rejects(run({ publicRoutes: ['/api/rpc/hello'] }), /publicRoutes: "\/api\/rpc\/hello" is a path of the framework/);
});

test('the features each need are checked before starting', async () => {
  await assert.rejects(
    start({ env: db.env(), features: [email(), jobs()] }),
    /the email feature needs the jobs feature, before it in the list/,
  );
  await assert.rejects(
    start({ env: db.env(), features: [rpc(), rpc()] }),
    /the rpc feature is in the list twice/,
  );
});

test("the health check answers while the database doesn't: 503 within seconds, and UP once it is back", async () => {
  const container = (what: string) => execFileSync('docker', [what, db.container.getId()]);
  container('pause'); // As a network that drops everything: nothing refused, nothing answered.
  try {
    const started = performance.now();
    // More of them than the pool has connections: none keeps the next one waiting.
    const answers = await Promise.all(
      Array.from({ length: 12 }, () => call(withAuth, '/api/health', { signal: AbortSignal.timeout(6000) })),
    );
    assert.deepEqual(new Set(answers.map((answer) => answer.status)), new Set([503]));
    assert.deepEqual(await answers[0]!.json(), { status: 'DOWN' });
    assert.ok(performance.now() - started < 5000);
  } finally {
    container('unpause');
  }
  const back = await call(withAuth, '/api/health', { signal: AbortSignal.timeout(6000) });
  assert.equal(back.status, 200);
});

test("verify-full, a certificate from an authority this machine doesn't know: how to give it", async () => {
  ownAuthority(db.container.getId(), [db.container.getHost()]);
  await assert.rejects(
    start({ env: { ...db.env(), 'db.ssl': 'verify-full' }, features: [auth()] }),
    (e: Error) =>
      /certificate/.test(e.message) && /NODE_EXTRA_CA_CERTS/.test(e.message) && /docs\/deploy\/hosted-postgres\.md/.test(e.message),
  );
  // Encrypted without checking it: as before.
  await (await start({ env: { ...db.env(), 'db.ssl': 'require' }, features: [auth()] })).close();
});

test('closing one server leaves the other registry open, including while its requests drain', async () => {
  const options = { settings: { ...db.env(), UB_DEV_MODE: 'true' }, features: [rpc()] };
  const first = await createUnobase(options);
  const second = await createUnobase(options);
  try {
    await first.start();
    await second.start();
    await first.close();
    await second.stop();
    // In dev mode the next lookup needs the registry connection again after one second.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    assert.ok(await second.functions!.find('hello'));
  } finally {
    await Promise.all([first.close(), second.close()]);
  }
});
