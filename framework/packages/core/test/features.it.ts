/**
 * A backend with only some features (docs/get-started/backend.md, "Features"). Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';

import { type Database, start, startDatabase } from '@unobase/testing';

import { auth } from '../../auth/src/index.ts';
import { type BackendOptions, createBackend, type RunningBackend } from '../../core/src/index.ts';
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

test("the old name of the list (pieces) is refused: ignored, the backend would start without auth's access rule", async () => {
  const options = { settings: db.env(), pieces: [auth(), rpc()] } as BackendOptions;
  await assert.rejects(createBackend(options), /createBackend: pieces is now features/);
});
