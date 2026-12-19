/**
 * A backend with only some features (docs/get-started/backend.md, "Features"). Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';

import { type Database, start, startDatabase, type StartOptions } from '@unobase/testing';

import { auth } from '../../auth/src/index.ts';
import type { RunningBackend } from '../../core/src/index.ts';
import { email } from '../../email/src/index.ts';
import { jobs } from '../../jobs/src/index.ts';
import { requireUser } from '../../hono/src/index.ts';
import { rpc } from '../../rpc/src/index.ts';

let db: Database;
let rpcOnly: RunningBackend;
let withAuth: RunningBackend;

before(async () => {
  db = await startDatabase();
  // No auth feature: no secret needed.
  const { 'auth.secret': _secret, ...env } = db.env();
  rpcOnly = await start({
    env: { ...env, 'backend.port': '0' },
    features: [rpc()],
    handleSignals: false,
    configure: (app) => {
      app.get('/custom/ping', (c) => c.json('pong'));
      app.get('/custom/me', (c) => c.json(requireUser(c).email));
    },
  });
  withAuth = await start({
    env: { ...db.env(), 'backend.port': '0' },
    features: [auth(), rpc()],
    handleSignals: false,
    configure: (app) => {
      app.get('/custom/ping', (c) => c.json('pong'));
    },
  });
});

after(async () => {
  await rpcOnly?.close();
  await withAuth?.close();
  await db?.stop();
});

const call = (server: RunningBackend, path: string, init: RequestInit = {}) =>
  fetch(`http://localhost:${server.port}${path}`, init);
const rpcCall = (server: RunningBackend, headers: Record<string, string> = {}) =>
  call(server, '/rpc/hello', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ name: 'features' }),
  });

test('without auth: every request is anonymous, the routes decide', async () => {
  assert.equal((await call(rpcOnly, '/actuator/health')).status, 200);
  const hello = await rpcCall(rpcOnly);
  assert.equal(hello.status, 200);
  assert.equal(await hello.json(), 'Hello, features!');
  // Nobody can log in, so no function asks for it: each decides.
  const projects = await call(rpcOnly, '/rpc/list_my_projects', { method: 'POST' });
  assert.equal(projects.status, 200);
  assert.deepEqual(await projects.json(), []);
  // No access rule: a project route is reached anonymously, and requireUser still refuses.
  assert.equal(await (await call(rpcOnly, '/custom/ping')).json(), 'pong');
  assert.equal((await call(rpcOnly, '/custom/me')).status, 401);
  // No other feature: their paths don't exist.
  for (const path of ['/auth/login', '/auth/me', '/storage/files', '/realtime/events', '/admin/api/overview']) {
    assert.equal((await call(rpcOnly, path)).status, 404, path);
  }
  // A token means nothing without auth: refused, so a client knows.
  assert.equal((await rpcCall(rpcOnly, { Authorization: 'Bearer not-a-session' })).status, 401);
  // Only the features' parts on the backend.
  assert.ok(rpcOnly.functions);
  assert.equal(rpcOnly.jobs, undefined);
  assert.equal(rpcOnly.store, undefined);
});

test('with auth: the access rule, and only the chosen features', async () => {
  assert.equal((await call(withAuth, '/custom/ping')).status, 401);
  assert.equal((await call(withAuth, '/rpc/list_my_projects', { method: 'POST' })).status, 401);
  assert.equal((await rpcCall(withAuth)).status, 200);
  const signup = await call(withAuth, '/auth/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `features-${randomUUID()}@example.com`, password: 'correct-horse-battery' }),
  });
  assert.equal(signup.status, 201);
  const { token } = (await signup.json()) as { token: string };
  const headers = { Authorization: `Bearer ${token}` };
  assert.equal(await (await call(withAuth, '/custom/ping', { headers })).json(), 'pong');
  assert.equal((await call(withAuth, '/storage/files', { headers })).status, 404);
  assert.equal((await rpcCall(withAuth, headers)).status, 200);
});

test('publicRoutes: each must be a route of the project, never one of the framework; said in the log', async () => {
  const run = (publicRoutes: string[], configure?: StartOptions['configure']) =>
    start({ env: db.env(), features: [auth(), rpc()], handleSignals: false, publicRoutes, configure });
  await assert.rejects(run(['/rpc/nothing']), /publicRoutes: "\/rpc\/nothing" is no route of this backend/);
  // As its route writes it.
  await assert.rejects(
    run(['/custom/items/:id'], (app) => void app.get('/custom/items/:item', (c) => c.json(1))),
    /publicRoutes: "\/custom\/items\/:id" is no route of this backend \(its routes: \/custom\/items\/:item\)/,
  );

  // A route for every address, not listed, would answer in its place: visitors would get a 401, and the log would lie.
  await assert.rejects(
    run(['/custom/items/:id'], (app) => {
      app.get('/custom/items/:id', (c) => c.json(1));
      app.get('*', (c) => c.json('page'));
    }),
    /publicRoutes: "\/custom\/items\/:id" would stay closed: GET \/\* answers it too, and needs a login/,
  );

  const lines: string[] = [];
  const log = console.log;
  console.log = (...args: unknown[]) => void lines.push(args.join(' '));
  let server: RunningBackend;
  try {
    // A pattern that matches the framework's paths too: they keep their own rule.
    server = await run(['/:area/:name'], (app) => void app.get('/:area/:name', (c) => c.json(c.req.param('name'))));
  } finally {
    console.log = log;
  }
  try {
    assert.ok(lines.includes('Unobase: routes without a login: [/:area/:name]'), lines.join('\n'));
    assert.equal(await (await call(server, '/shop/tea')).json(), 'tea');
    for (const path of ['/auth/sessions', '/storage/files', '/realtime/events', '/rpc/list_my_projects']) {
      assert.equal((await call(server, path)).status, 401, path);
    }
  } finally {
    await server.close();
  }
});

test('publicRoutes without auth: nobody can log in, so no route closes another', async () => {
  const { 'auth.secret': _secret, ...env } = db.env();
  const server = await start({
    env: { ...env, 'backend.port': '0' },
    features: [rpc()],
    handleSignals: false,
    publicRoutes: ['/custom/items'],
    configure: (app) => {
      app.get('/custom/items', (c) => c.json('items'));
      app.get('*', (c) => c.json('page'));
    },
  });
  try {
    assert.equal(await (await call(server, '/custom/items')).json(), 'items');
    assert.equal(await (await call(server, '/custom/other')).json(), 'page');
  } finally {
    await server.close();
  }
});

test('publicRoutes by method: a GET route for every address leaves a POST open; app.all replaces a SQL function', async () => {
  const server = await start({
    env: db.env(),
    features: [auth(), rpc()],
    handleSignals: false,
    publicRoutes: ['/custom/webhook', '/rpc/hello'],
    configure: (app) => {
      app.post('/custom/webhook', (c) => c.json('received'));
      app.all('/rpc/hello', (c) => c.json('from code'));
      app.get('/pages/*', (c) => c.json('page'));
      app.get('/custom/*', (c) => c.json('page'));
    },
  });
  try {
    const post = { method: 'POST' };
    assert.equal(await (await call(server, '/custom/webhook', post)).json(), 'received');
    assert.equal((await call(server, '/custom/webhook')).status, 401);
    assert.equal((await call(server, '/custom/webhook', { method: 'HEAD' })).status, 401);
    assert.equal(await (await call(server, '/rpc/hello', post)).json(), 'from code');
  } finally {
    await server.close();
  }
});

test('the features each need are checked before starting', async () => {
  await assert.rejects(
    start({ env: db.env(), features: [email(), jobs()], handleSignals: false }),
    /the email feature needs the jobs feature, before it in the list/,
  );
  await assert.rejects(
    start({ env: db.env(), features: [rpc(), rpc()], handleSignals: false }),
    /the rpc feature is in the list twice/,
  );
});
