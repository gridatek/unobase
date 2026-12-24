/**
 * The admin API (docs/features/admin.md): a user with the admin role; in dev mode, this machine without logging in. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';
import ajv2020 from 'ajv/dist/2020.js';
import ajvFormats from 'ajv-formats';
import { parse } from 'yaml';

import { isLoopback } from '../../admin/src/routes.ts';

let db: Database;
let dev: RunningServer;
let prod: RunningServer;

before(async () => {
  db = await startDatabase();
  // No job worker: the jobs stay as the tests leave them.
  dev = await start({ env: { ...db.env(), UB_DEV_MODE: 'true', 'jobs.concurrency': '0' } });
  prod = await start({ env: { ...db.env(), UB_DEV_MODE: 'false', 'jobs.concurrency': '0' } });
});

after(async () => {
  await dev?.close();
  await prod?.close();
  await db?.stop();
});

const url = (server: RunningServer, path: string) => `http://localhost:${server.port}${path}`;

/**
 * The framework's spec (framework/packages/openapi/spec/openapi.yaml): every admin API answer in these tests is checked
 * against it, as the E2E tests check the others (projects/demo/e2e/tests/contract.ts): its path and method described,
 * its status listed, a JSON body matching its schema.
 */
const SPEC = parse(readFileSync(resolve(import.meta.dirname, '../../openapi/spec/openapi.yaml'), 'utf8'));
const ajv = new ajv2020.default({ strict: false, allErrors: true });
ajvFormats.default(ajv);
ajv.addSchema(SPEC, 'openapi');
const escape = (part: string) => part.replaceAll('~', '~0').replaceAll('/', '~1');
const pattern = (template: string) => new RegExp('^' + template.replace(/\{[^}]+\}/g, '[^/]+') + '$');

async function followsSpec(method: string, path: string, response: Response): Promise<void> {
  if (!path.startsWith('/admin/api/')) return;
  const where = `${method} ${path} → ${response.status}`;
  const template = Object.keys(SPEC.paths).find((p) => pattern(p).test(path));
  assert.ok(template, `${where}: not in the spec`);
  const operation = SPEC.paths[template][method.toLowerCase()];
  assert.ok(operation, `${where}: no ${method} in the spec`);
  let found = operation.responses[String(response.status)];
  assert.ok(found, `${where}: status not in the spec`);
  let base = ['paths', template, method.toLowerCase(), 'responses', String(response.status)].map(escape).join('/');
  if (found.$ref) {
    base = found.$ref.slice(2);
    found = base.split('/').reduce((node: any, key: string) => node[key], SPEC);
  }
  if (!found.content?.['application/json']) {
    assert.equal((await response.clone().text()).length, 0, `${where}: no body in the spec`);
    return;
  }
  const check = ajv.getSchema(`openapi#/${base}/content/application~1json/schema`)!;
  assert.ok(check(await response.clone().json()), `${where}: ${ajv.errorsText(check.errors, { dataVar: 'body' })}`);
}

/** fetch, its admin API answers checked against the spec. */
async function checkedFetch(target: string, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(target, init);
  await followsSpec(init.method ?? 'GET', new URL(target).pathname, response);
  return response;
}

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  return checkedFetch(url(dev, path), {
    ...init,
    headers: init.body ? { 'Content-Type': 'application/json' } : {},
  });
}

async function json<T = any>(path: string): Promise<T> {
  const response = await call(path);
  assert.equal(response.status, 200, `${path}: ${response.status} ${await response.clone().text()}`);
  return (await response.json()) as T;
}

async function signup(): Promise<{ id: string; email: string }> {
  const email = `admin-${randomUUID()}@example.com`;
  const response = await call('/api/auth/sign-up/email', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'correct-horse-battery', name: '' }),
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { user: { id: string } };
  return { id: body.user.id, email };
}

test('outside dev mode: a logged-in user with the admin role; in dev mode, this machine without logging in', async () => {
  const paths = [
    '/admin/api/overview',
    '/admin/api/users',
    '/admin/api/jobs',
    '/admin/api/schedules',
    '/admin/api/files',
  ];
  // A user of the project, logged in on the backend outside dev mode.
  const email = `staff-${randomUUID()}@example.com`;
  const signedUp = await checkedFetch(url(prod, '/api/auth/sign-up/email'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'correct-horse-battery', name: '' }),
  });
  assert.equal(signedUp.status, 200);
  const { token, user } = (await signedUp.json()) as { token: string; user: { id: string } };
  const as = (path: string) => checkedFetch(url(prod, path), { headers: { Authorization: `Bearer ${token}` } });

  for (const path of paths) {
    assert.equal((await checkedFetch(url(prod, path))).status, 401, `${path}, not logged in`);
    assert.equal((await as(path)).status, 403, `${path}, without the admin role`);
    assert.equal((await call(path)).status, 200, `${path}, dev mode from this machine`);
  }
  await db.owner`SELECT ub.grant_role(${user.id}::uuid, 'admin')`;
  for (const path of paths) assert.equal((await as(path)).status, 200, `${path}, with the admin role`);
});

test('dev mode, through a proxy on this machine: a login, as from anywhere else', async () => {
  // The proxy (Caddy, nginx) reaches the backend from this machine; the browser is wherever the header says.
  for (const headers of [
    { 'X-Forwarded-For': '203.0.113.9' },
    { Forwarded: 'for=203.0.113.9' },
    { 'X-Real-IP': '203.0.113.9' },
  ] as Record<string, string>[]) {
    const response = await checkedFetch(url(dev, '/admin/api/overview'), { headers });
    assert.equal(response.status, 401, JSON.stringify(headers));
  }
});

test('dev mode, without logging in: from this machine by its loopback addresses, not by its network address', async (t) => {
  const path = '/admin/api/schedules';
  for (const host of ['127.0.0.1', '[::1]']) {
    assert.equal((await checkedFetch(`http://${host}:${dev.port}${path}`)).status, 200, host);
  }
  // As another machine's request: the backend sees a network address.
  const network = Object.values(networkInterfaces())
    .flatMap((addresses) => addresses ?? [])
    .find((address) => address.family === 'IPv4' && !address.internal);
  if (!network) {
    // Offline. Not in CI: the check must not disappear there.
    assert.ok(!process.env.CI, 'no network address in CI');
    t.skip('this machine has no network address');
    return;
  }
  assert.equal((await checkedFetch(`http://${network.address}:${dev.port}${path}`)).status, 401);
});

test('dev mode outside the local environment (debugging in production): a login, from this machine too', async () => {
  // An environment of the project's own has its seeds folder.
  const folder = db.copyDb();
  mkdirSync(join(folder, 'seeds', 'qa-eu'));
  for (const environment of ['staging', 'production', 'qa-eu']) {
    const server = await start({
      env: { ...db.env(), UB_DEV_MODE: 'true', UB_ENV: environment, 'db.location': folder, 'jobs.concurrency': '0' },
    });
    try {
      assert.equal((await checkedFetch(url(server, '/admin/api/schedules'))).status, 401, environment);
    } finally {
      await server.close();
    }
  }
});

test('from this machine only', () => {
  for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '127.0.1.1']) assert.ok(isLoopback(address), address);
  for (const address of [undefined, '', '10.0.0.2', '192.168.1.4', '::ffff:10.0.0.2', 'fe80::1']) {
    assert.ok(!isLoopback(address), String(address));
  }
});

test('overview: the counts and the versions', async () => {
  await signup();
  const o = await json('/admin/api/overview');
  assert.equal(o.project, db.env()['db.name']);
  assert.match(o.framework.version, /^\d+\.\d+\.\d+/);
  assert.match(o.framework.migration, /^\d+$/);
  assert.ok(o.users.total >= 1 && o.users.lastSevenDays >= 1);
  assert.deepEqual(Object.keys(o.jobs).sort(), ['done', 'failed', 'pending', 'running']);
  assert.deepEqual(Object.keys(o.emails).sort(), ['done', 'failed', 'pending', 'running']);
  assert.equal(typeof o.files.total, 'number');
  assert.equal(typeof o.schedules, 'number');
});

test('users: search, and give and take away a role', async () => {
  const user = await signup();
  const [found] = await json(`/admin/api/users?search=${encodeURIComponent(user.email)}`);
  assert.equal(found.id, user.id);
  assert.equal(found.emailVerified, false);
  assert.equal(found.external, false);
  assert.deepEqual(found.roles, ['user']);
  // A % in the search is a character, not a wildcard.
  assert.deepEqual(await json('/admin/api/users?search=%25%25nobody%25%25'), []);

  const role = (body: unknown) =>
    call(`/admin/api/users/${user.id}/roles`, { method: 'POST', body: JSON.stringify(body) });
  assert.equal((await role({ role: 'moderator', granted: true })).status, 204);
  const [granted] = await json(`/admin/api/users?search=${encodeURIComponent(user.email)}`);
  assert.deepEqual(granted.roles, ['moderator', 'user']);
  const [{ role: given }] = await db.owner`SELECT role FROM ub.user WHERE id = ${user.id}`;
  assert.equal(given, 'moderator,user');
  assert.equal((await role({ role: 'moderator', granted: false })).status, 204);
  const [revoked] = await json(`/admin/api/users?search=${encodeURIComponent(user.email)}`);
  assert.deepEqual(revoked.roles, ['user']);

  // Refused: a bad body, a role name SQL refuses, a user that doesn't exist.
  assert.equal((await role({ role: 'moderator' })).status, 400);
  assert.equal((await role({ role: 'Not A Role', granted: true })).status, 400);
  const missing = await call(`/admin/api/users/${randomUUID()}/roles`, {
    method: 'POST',
    body: JSON.stringify({ role: 'admin', granted: true }),
  });
  assert.equal(missing.status, 404);
  assert.equal((await call('/admin/api/users/nope/roles', { method: 'POST', body: '{}' })).status, 400);
  // Over backend.max-body-size-kb.
  assert.equal((await role({ role: 'x'.repeat(1024 * 1024), granted: true })).status, 413);
});

test("users: one of external mode has roles here too, or null when the login server's tokens have them", async () => {
  const email = `external-${randomUUID()}@example.com`;
  await db.owner`
    WITH made AS (INSERT INTO ub.user (name, email, "emailVerified", role) VALUES ('', ${email}, true, 'user') RETURNING id)
    INSERT INTO ub.account ("userId", "providerId", "accountId", "updatedAt") SELECT id, 'external', id::text, now() FROM made`;
  const path = `/admin/api/users?search=${encodeURIComponent(email)}`;
  const [found] = await json(path);
  assert.deepEqual([found.external, found.roles], [true, ['user']]);

  const issuer = createServer((_, response) => response.end(JSON.stringify({ issuer: 'here', jwks_uri: 'here/keys' })));
  await new Promise<void>((done) => issuer.listen(0, done));
  const external = await start({
    env: {
      ...db.env(),
      UB_DEV_MODE: 'true',
      'jobs.concurrency': '0',
      'auth.mode': 'external',
      'auth.external.issuer': `http://localhost:${(issuer.address() as { port: number }).port}`,
      'auth.external.audience': 'api',
      'auth.external.client-id': 'web',
      'auth.external.scope': 'openid',
      'auth.external.roles-claim': 'groups',
    },
  }).finally(() => issuer.close());
  try {
    const [inTokens] = (await (await checkedFetch(url(external, path))).json()) as { roles: unknown }[];
    assert.equal(inTokens!.roles, null);
  } finally {
    await external.close();
  }
});

test('users: who is banned, why and until when; over, it no longer shows', async () => {
  const user = await signup();
  const found = async () => {
    const [{ banned, banReason, banExpires }] = await json(`/admin/api/users?search=${encodeURIComponent(user.email)}`);
    return { banned, banReason, banExpires };
  };
  assert.deepEqual(await found(), { banned: false, banReason: null, banExpires: null });
  const ban = (until: string | null) =>
    db.owner`UPDATE ub.user SET banned = true, "banReason" = 'Spam', "banExpires" = ${until} WHERE id = ${user.id}`;
  await ban(null);
  assert.deepEqual(await found(), { banned: true, banReason: 'Spam', banExpires: null });
  await ban('2100-01-01T00:00:00Z');
  assert.equal(new Date((await found()).banExpires).getTime(), Date.UTC(2100, 0, 1));
  await ban('2020-01-01T00:00:00Z');
  assert.deepEqual(await found(), { banned: false, banReason: null, banExpires: null });
});

test('jobs and emails: listed apart, an email without its body; a failed job runs again', async () => {
  const [{ id: failed }] = await db.owner`
    INSERT INTO ub.jobs (kind, run_as, status, attempts, last_error, finished_at)
    VALUES ('admin_test', 'system', 'failed', 5, 'it broke', now()) RETURNING id`;
  const [{ id: email }] = await db.owner`
    INSERT INTO ub.jobs (kind, payload, run_as)
    VALUES ('send_email', '{"to": "a@example.com", "subject": "Hello", "text": "secret body"}', 'system') RETURNING id`;

  const jobs = await json('/admin/api/jobs?exclude=send_email');
  assert.ok(jobs.some((j: any) => j.id === Number(failed) && j.lastError === 'it broke'));
  assert.ok(!jobs.some((j: any) => j.kind === 'send_email'));
  const emails = await json('/admin/api/jobs?kind=send_email');
  const sent = emails.find((j: any) => j.id === Number(email));
  assert.deepEqual(sent.payload, { to: 'a@example.com', subject: 'Hello' });
  assert.deepEqual(
    (await json('/admin/api/jobs?status=failed')).map((j: any) => j.status).filter((s: string) => s !== 'failed'),
    [],
  );
  assert.equal((await call('/admin/api/jobs?status=lost')).status, 400);

  assert.equal((await call(`/admin/api/jobs/${failed}/retry`, { method: 'POST' })).status, 204);
  const [job] = await db.owner`SELECT status, attempts, finished_at FROM ub.jobs WHERE id = ${failed}`;
  assert.deepEqual({ ...job }, { status: 'pending', attempts: 0, finished_at: null });
  // Only a failed job.
  assert.equal((await call(`/admin/api/jobs/${failed}/retry`, { method: 'POST' })).status, 404);
  assert.equal((await call('/admin/api/jobs/abc/retry', { method: 'POST' })).status, 400);
});

test('schedules and files', async () => {
  await db.owner`SELECT ub.schedule_job('admin_nightly', '0 3 * * *', 'admin_test')`;
  const schedules = await json('/admin/api/schedules');
  assert.ok(schedules.some((s: any) => s.name === 'admin_nightly' && s.cron === '0 3 * * *'));

  const user = await signup();
  await db.owner`INSERT INTO ub.files (owner_id, name, path, size, content_type)
    VALUES (${user.id}, 'report.pdf', ${`${user.id}/report.pdf`}, 2048, 'application/pdf')`;
  const files = await json('/admin/api/files');
  const file = files.find((f: any) => f.ownerEmail === user.email);
  assert.equal(file.name, 'report.pdf');
  assert.equal(file.size, 2048);
});
