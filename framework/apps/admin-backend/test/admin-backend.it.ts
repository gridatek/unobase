/**
 * The admin backend (docs/admin.md): src/main.ts started as it runs, on a test database with the demo's settings, in
 * dev mode and outside it. Needs Docker.
 */
import assert from 'node:assert/strict';
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { type Database, startDatabase } from '@unobase/testing';

const DEV = 18108;
const PROD = 18109;
let db: Database;
const servers: ChildProcess[] = [];

/**
 * Starts the admin backend on this port, as nx serve does: the demo's settings from their file (unobase env writes it
 * from unobase.yaml, Node reads it), the test database's address and accounts winning over them.
 */
async function startAdminBackend(port: number, devMode: boolean): Promise<void> {
  let output = '';
  const demo = join(import.meta.dirname, '../../../../projects/demo');
  const cli = join(import.meta.dirname, '../../../packages/cli/src/main.ts');
  const written = spawnSync(process.execPath, [cli, '--project', demo, 'env'], { encoding: 'utf8' });
  assert.equal(written.status, 0, written.stderr);
  const args = [`--env-file=${join(demo, 'unobase', '.env')}`, join(import.meta.dirname, '../src/main.ts')];
  const server = spawn(process.execPath, args, {
    env: {
      ...process.env,
      ...db.env(),
      UB_DB_LOCATION: join(demo, 'unobase', 'db'),
      UB_ADMIN_BACKEND_PORT: String(port),
      UB_DEV_MODE: String(devMode),
      UB_JOBS_CONCURRENCY: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  servers.push(server);
  for (const stream of [server.stdout!, server.stderr!]) stream.on('data', (chunk) => (output += chunk));
  for (let i = 0; i < 100; i++) {
    const up = await fetch(`http://127.0.0.1:${port}/actuator/health`).then(
      (r) => r.ok,
      () => false,
    );
    if (up) {
      assert.match(output, /pieces: auth, admin/);
      return;
    }
    if (server.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.fail(`the admin backend didn't start:\n${output}`);
}

before(async () => {
  db = await startDatabase();
  await startAdminBackend(DEV, true);
  await startAdminBackend(PROD, false);
});

after(async () => {
  for (const server of servers) {
    if (server.exitCode === null) {
      server.kill('SIGTERM');
      await once(server, 'exit');
    }
  }
  await db?.stop();
});

const at = (port: number, path: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${port}${path}`, init);

test('dev mode: the admin API, on its own port, from this machine without logging in', async () => {
  const response = await at(DEV, '/admin/api/overview');
  assert.equal(response.status, 200, await response.clone().text());
  const overview = (await response.json()) as { project: string; framework: { migration: string | null } };
  // The project is its database's name: the test database's, which wins over the demo's settings.
  assert.equal(overview.project, db.env()['UB_DB_NAME']);
  assert.ok(overview.framework.migration, 'the framework migrations are applied');
});

test('outside dev mode: a user of the project who logs in on it, with the admin role', async () => {
  assert.equal((await at(PROD, '/admin/api/overview')).status, 401);
  const signedUp = await at(PROD, '/auth/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `builder-${randomUUID()}@example.com`, password: 'correct-horse-battery' }),
  });
  assert.equal(signedUp.status, 201);
  const { token, user } = (await signedUp.json()) as { token: string; user: { id: string } };
  const headers = { Authorization: `Bearer ${token}` };
  assert.equal((await at(PROD, '/admin/api/overview', { headers })).status, 403);
  await db.owner`SELECT ub_auth.grant_role(${user.id}::uuid, 'admin')`;
  assert.equal((await at(PROD, '/admin/api/overview', { headers })).status, 200);
});

test('the admin frontend at /admin/, open to all: its build (nx build admin-frontend, before this test)', async () => {
  for (const port of [DEV, PROD]) {
    const page = await at(port, '/admin/users');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<base href="\/admin\/"/);
    assert.deepEqual(await (await at(port, '/admin/config.json')).json(), {
      backendUrl: '',
      storageUrl: '',
      authClientId: '',
    });
    const root = await at(port, '/', { redirect: 'manual' });
    assert.equal(root.headers.get('Location'), '/admin/');
  }
});

test('only the auth and admin pieces: no other route of the framework', async () => {
  for (const [method, path] of [
    ['POST', '/rpc/hello'],
    ['GET', '/storage/files'],
    ['GET', '/realtime/events'],
  ] as const) {
    // No piece answers it: the access rule asks for a login (401), then the backend has no route (404).
    assert.ok([401, 404].includes((await at(DEV, path, { method })).status), path);
  }
});
