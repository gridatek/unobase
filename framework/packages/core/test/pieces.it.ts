/**
 * A backend with only some pieces (docs/backend.md, "Pieces"). Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';

import { auth } from '../../auth/src/index.ts';
import type { RunningBackend } from '../../core/src/index.ts';
import { email } from '../../email/src/index.ts';
import { jobs } from '../../jobs/src/index.ts';
import { requireUser } from '../../hono/src/index.ts';
import { rpc } from '../../rpc/src/index.ts';
import { start } from './server.ts';
import { type Database, startDatabase } from './support.ts';

let db: Database;
let rpcOnly: RunningBackend;
let withAuth: RunningBackend;

before(async () => {
  db = await startDatabase();
  // No auth piece: no secret needed.
  const { UB_AUTH_SECRET: _secret, ...env } = db.env();
  rpcOnly = await start({
    env: { ...env, UB_BACKEND_PORT: '0' },
    pieces: [rpc()],
    handleSignals: false,
    configure: (app) => {
      app.get('/custom/ping', (c) => c.json('pong'));
      app.get('/custom/me', (c) => c.json(requireUser(c).email));
    },
  });
  withAuth = await start({
    env: { ...db.env(), UB_BACKEND_PORT: '0' },
    pieces: [auth(), rpc()],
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
    body: JSON.stringify({ name: 'pieces' }),
  });

test('without auth: every request is anonymous, the routes decide', async () => {
  assert.equal((await call(rpcOnly, '/actuator/health')).status, 200);
  const hello = await rpcCall(rpcOnly);
  assert.equal(hello.status, 200);
  assert.equal(await hello.json(), 'Hello, pieces!');
  // No access rule: a project route is reached anonymously, and requireUser still refuses.
  assert.equal(await (await call(rpcOnly, '/custom/ping')).json(), 'pong');
  assert.equal((await call(rpcOnly, '/custom/me')).status, 401);
  // No other piece: their paths don't exist.
  for (const path of ['/auth/login', '/auth/me', '/storage/files', '/realtime/events', '/admin/api/overview']) {
    assert.equal((await call(rpcOnly, path)).status, 404, path);
  }
  // A token means nothing without auth: refused, so a client knows.
  assert.equal((await rpcCall(rpcOnly, { Authorization: 'Bearer not-a-session' })).status, 401);
  // Only the pieces' parts on the backend.
  assert.ok(rpcOnly.functions);
  assert.equal(rpcOnly.jobs, undefined);
  assert.equal(rpcOnly.store, undefined);
});

test('with auth: the access rule, and only the chosen pieces', async () => {
  assert.equal((await call(withAuth, '/custom/ping')).status, 401);
  assert.equal((await rpcCall(withAuth)).status, 200);
  const signup = await call(withAuth, '/auth/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `pieces-${randomUUID()}@example.com`, password: 'correct-horse-battery' }),
  });
  assert.equal(signup.status, 201);
  const { token } = (await signup.json()) as { token: string };
  const headers = { Authorization: `Bearer ${token}` };
  assert.equal(await (await call(withAuth, '/custom/ping', { headers })).json(), 'pong');
  assert.equal((await call(withAuth, '/storage/files', { headers })).status, 404);
  assert.equal((await rpcCall(withAuth, headers)).status, 200);
});

test('the pieces each need are checked before starting', async () => {
  await assert.rejects(
    start({ env: db.env(), pieces: [email(), jobs()], handleSignals: false }),
    /the email piece needs the jobs piece, before it in the list/,
  );
  await assert.rejects(
    start({ env: db.env(), pieces: [rpc(), rpc()], handleSignals: false }),
    /the rpc piece is in the list twice/,
  );
});
