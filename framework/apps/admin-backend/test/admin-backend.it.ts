/**
 * The admin backend (docs/features/admin.md): src/main.ts started as it runs, with the config.yaml unobase admin writes
 * it (the test database's settings, its port), in dev mode and outside it; never unobase.yaml. Needs Docker.
 */
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { CODE_KEYS } from '@unobase/core/settings';
import { type Database, startDatabase } from '@unobase/testing';
import { stringify } from 'yaml';

const DEV = 18108;
const PROD = 18109;
let db: Database;
const servers: ChildProcess[] = [];
const folders: string[] = [];

/** A config.yaml as unobase admin writes it: these settings (by key), nested as in unobase.yaml. */
function configFile(values: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'ub-admin-'));
  folders.push(dir);
  const settings: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    // The code's own keys (db.location) are never in a file.
    if (CODE_KEYS.includes(key)) continue;
    const parts = key.split('.');
    let node = settings;
    for (const part of parts.slice(0, -1)) node = (node[part] ??= {}) as Record<string, unknown>;
    node[parts.at(-1)!] = value;
  }
  const file = join(dir, 'config.yaml');
  writeFileSync(file, stringify(settings));
  return file;
}

/** Starts the admin backend on this port, as unobase admin does: its config.yaml, the test database's. */
async function startAdminBackend(port: number, devMode: boolean, settings: Record<string, string> = {}): Promise<void> {
  let output = '';
  const file = configFile({ ...db.env(), 'backend.port': String(port), 'jobs.concurrency': '0', ...settings });
  const server = spawn(process.execPath, [join(import.meta.dirname, '../src/main.ts'), file], {
    env: { ...process.env, UB_DEV_MODE: String(devMode) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  servers.push(server);
  for (const stream of [server.stdout!, server.stderr!]) stream.on('data', (chunk) => (output += chunk));
  for (let i = 0; i < 100; i++) {
    const up = await fetch(`http://127.0.0.1:${port}/api/health`).then(
      (r) => r.ok,
      () => false,
    );
    if (up) {
      assert.match(output, /features: auth, admin/);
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
  await startAdminBackend(PROD, false, { 'admin-frontend.auth-client-id': 'shop-admin' });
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
  const response = await at(DEV, '/api/admin/overview');
  assert.equal(response.status, 200, await response.clone().text());
  const overview = (await response.json()) as { project: string; framework: { migration: string | null } };
  // The project is its database's name: the test database's, which wins over the demo's settings.
  assert.equal(overview.project, db.env()['db.name']);
  assert.ok(overview.framework.migration, 'the framework migrations are applied');
});

test('outside dev mode: a user of the project who logs in on it, with the admin role', async () => {
  assert.equal((await at(PROD, '/api/admin/overview')).status, 401);
  const signedUp = await at(PROD, '/api/auth/sign-up/email', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `builder-${randomUUID()}@example.com`, password: 'correct-horse-battery', name: '' }),
  });
  assert.equal(signedUp.status, 200);
  const { token, user } = (await signedUp.json()) as { token: string; user: { id: string } };
  const headers = { Authorization: `Bearer ${token}` };
  assert.equal((await at(PROD, '/api/admin/overview', { headers })).status, 403);
  await db.owner`SELECT ub.grant_role(${user.id}::uuid, 'admin')`;
  assert.equal((await at(PROD, '/api/admin/overview', { headers })).status, 200);
});

test('the admin frontend at /admin/, open to all: its build (nx build admin-frontend, before this test)', async () => {
  for (const port of [DEV, PROD]) {
    const page = await at(port, '/admin/users');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<base href="\/admin\/"/);
    assert.deepEqual(await (await at(port, '/admin/config.json')).json(), {
      backendUrl: '',
      storageUrl: '',
      // The page's own client at the login server, when the settings name one.
      authClientId: port === PROD ? 'shop-admin' : '',
    });
    const root = await at(port, '/', { redirect: 'manual' });
    assert.equal(root.headers.get('Location'), '/admin/');
  }
});

test("the page's files: their types, and how long a browser keeps them", async () => {
  const index = await at(DEV, '/admin/');
  assert.equal(index.status, 200);
  assert.match(index.headers.get('Content-Type')!, /^text\/html/);
  assert.equal(index.headers.get('Cache-Control'), 'no-cache');
  const html = await index.text();
  // Named by their content: kept for good.
  for (const [name, type] of [
    [/src="(main-\w+\.js)"/.exec(html)?.[1], 'text/javascript; charset=utf-8'],
    [/href="(styles-\w+\.css)"/.exec(html)?.[1], 'text/css; charset=utf-8'],
  ]) {
    assert.ok(name, `a ${type} file in index.html`);
    const file = await at(DEV, `/admin/${name}`);
    assert.equal(file.status, 200, name);
    assert.equal(file.headers.get('Content-Type'), type);
    assert.equal(file.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
  }
  // Not those: config.json is written per deployment.
  for (const [name, type] of [['config.json', 'application/json'], ['favicon.ico', 'image/x-icon']]) {
    const file = await at(DEV, `/admin/${name}`);
    assert.equal(file.headers.get('Content-Type'), type);
    assert.equal(file.headers.get('Cache-Control'), 'no-cache', name);
  }
});

test('under /admin/: a page of the app is index.html; a missing file or API path, 404; nothing outside the build', async () => {
  for (const path of ['/admin/users', '/admin/jobs', '/admin/emails/']) {
    assert.match(await (await at(DEV, path)).text(), /<base href="\/admin\/"/, path);
  }
  const redirect = await at(DEV, '/admin', { redirect: 'manual' });
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get('Location'), '/admin/');
  for (const path of ['/admin/missing.js', '/api/admin/nothing']) {
    const missing = await at(DEV, path);
    assert.equal(missing.status, 404, path);
    assert.deepEqual(await missing.json(), { error: 'not_found', message: 'Not found' });
  }
  // As written: fetch would resolve the ".." itself. The package's own package.json is next to the build.
  const raw = (path: string) =>
    new Promise<string>((resolve, reject) => {
      request({ host: '127.0.0.1', port: DEV, path }, (response) => {
        let body = '';
        response.on('data', (chunk) => (body += chunk));
        response.on('end', () => resolve(body ? `${response.statusCode} ${JSON.parse(body).error}` : `${response.statusCode}`));
      })
        .on('error', reject)
        .end();
    });
  assert.equal(await raw('/admin/../package.json'), '401 unauthorized');
  // Hono's server refuses an encoded dot itself.
  assert.equal(await raw('/admin/%2e%2e/package.json'), '400');
  assert.equal(await raw('/admin/..%2fpackage.json'), '404 not_found');
});

test('only the auth and admin features: no other route of the framework', async () => {
  for (const [method, path] of [
    ['POST', '/api/rpc/hello'],
    ['GET', '/api/storage/files'],
    ['GET', '/api/realtime/events'],
  ] as const) {
    // No feature answers it: the access rule asks for a login (401), then the backend has no route (404).
    assert.ok([401, 404].includes((await at(DEV, path, { method })).status), path);
  }
});
