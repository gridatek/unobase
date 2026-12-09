/**
 * The admin backend (docs/features/admin.md): src/main.ts started as it runs, with a project's unobase.yaml (the demo's SQL, the
 * test database), in dev mode and outside it. Needs Docker.
 */
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { settingOf } from '@unobase/core/settings';
import { type Database, startDatabase } from '@unobase/testing';
import { stringify } from 'yaml';

const DEV = 18108;
const PROD = 18109;
let db: Database;
const servers: ChildProcess[] = [];
const folders: string[] = [];

/**
 * A project's folder for the test: its unobase.yaml, its unobase-local.yaml with these settings (by variable; this
 * machine's, services.admin among them), a copy of the demo's db/ next to them.
 */
function projectFolder(variables: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'ub-admin-'));
  folders.push(dir);
  const settings: Record<string, unknown> = {};
  for (const [variable, value] of Object.entries(variables)) {
    const key = settingOf(variable)?.key;
    if (!key) continue;
    const parts = key.split('.');
    let node = settings;
    for (const part of parts.slice(0, -1)) node = (node[part] ??= {}) as Record<string, unknown>;
    node[parts.at(-1)!] = value;
  }
  writeFileSync(join(dir, 'unobase.yaml'), 'project: demo\n');
  writeFileSync(join(dir, 'unobase-local.yaml'), stringify(settings));
  cpSync(join(import.meta.dirname, '../../../../projects/demo/unobase/db'), join(dir, 'db'), { recursive: true });
  return dir;
}

/** Starts the admin backend on this port, as unobase admin does: a project's unobase.yaml, the test database's. */
async function startAdminBackend(port: number, devMode: boolean): Promise<void> {
  let output = '';
  const dir = projectFolder({ ...db.env(), UB_SERVICES_ADMIN: String(port), UB_JOBS_CONCURRENCY: '0' });
  const server = spawn(process.execPath, [join(import.meta.dirname, '../src/main.ts'), join(dir, 'unobase.yaml')], {
    env: { ...process.env, UB_DEV_MODE: String(devMode) },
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
  for (const dir of folders) rmSync(dir, { recursive: true, force: true });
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
