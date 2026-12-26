/**
 * The admin API (docs/features/admin.md): for a logged-in user with the admin role, in dev mode too. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';
import ajv2020 from 'ajv/dist/2020.js';
import ajvFormats from 'ajv-formats';
import { parse } from 'yaml';

import { FakeOidcProvider } from '../../auth/test/fake-oidc.ts';

let db: Database;
let server: RunningServer;
/** The token of a user with the admin role. */
let admin: string;

before(async () => {
  db = await startDatabase();
  // No job worker: the jobs stay as the tests leave them. Dev mode opens nothing here.
  server = await start({ env: { ...db.env(), UB_DEV_MODE: 'true', 'jobs.concurrency': '0' } });
  const { id, token } = await signup();
  await db.owner`SELECT ub.grant_role(${id}::uuid, 'admin')`;
  admin = token;
});

after(async () => {
  await server?.close();
  await db?.stop();
});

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
  if (!path.startsWith('/api/admin/')) return;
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

/** A call by the holder of this token (null: not logged in), its admin API answers checked against the spec. */
async function call(path: string, init: RequestInit = {}, token: string | null = admin, at = server): Promise<Response> {
  const response = await fetch(`http://localhost:${at.port}${path}`, {
    ...init,
    headers: {
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  await followsSpec(init.method ?? 'GET', path.split('?')[0]!, response);
  return response;
}

async function json<T = any>(path: string): Promise<T> {
  const response = await call(path);
  assert.equal(response.status, 200, `${path}: ${response.status} ${await response.clone().text()}`);
  return (await response.json()) as T;
}

async function signup(): Promise<{ id: string; email: string; token: string }> {
  const email = `admin-${randomUUID()}@example.com`;
  const body = JSON.stringify({ email, password: 'correct-horse-battery', name: '' });
  const response = await call('/api/auth/sign-up/email', { method: 'POST', body }, null);
  assert.equal(response.status, 200);
  const { user } = (await response.json()) as { user: { id: string } };
  return { id: user.id, email, token: response.headers.get('set-auth-token')! };
}

test('for a logged-in user with the admin role: in dev mode, from this machine, too', async () => {
  const { id, token } = await signup();
  const paths = ['overview', 'users', 'jobs', 'schedules', 'files'].map((name) => `/api/admin/${name}`);
  for (const path of paths) {
    assert.equal((await call(path, {}, null)).status, 401, `${path}, not logged in`);
    assert.equal((await call(path, {}, token)).status, 403, `${path}, without the admin role`);
  }
  await db.owner`SELECT ub.grant_role(${id}::uuid, 'admin')`;
  for (const path of paths) assert.equal((await call(path, {}, token)).status, 200, `${path}, with the admin role`);
});

test('routes only: no page at /admin', async () => {
  for (const path of ['/admin', '/admin/', '/admin/users']) assert.equal((await call(path)).status, 404, path);
});

test('overview: the counts and the versions', async () => {
  await signup();
  const o = await json('/api/admin/overview');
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
  const [found] = await json(`/api/admin/users?search=${encodeURIComponent(user.email)}`);
  assert.equal(found.id, user.id);
  assert.equal(found.emailVerified, false);
  assert.equal(found.external, false);
  assert.deepEqual(found.roles, ['user']);
  // A % in the search is a character, not a wildcard.
  assert.deepEqual(await json('/api/admin/users?search=%25%25nobody%25%25'), []);

  const role = (body: unknown) =>
    call(`/api/admin/users/${user.id}/roles`, { method: 'POST', body: JSON.stringify(body) });
  assert.equal((await role({ role: 'moderator', granted: true })).status, 204);
  const [granted] = await json(`/api/admin/users?search=${encodeURIComponent(user.email)}`);
  assert.deepEqual(granted.roles, ['moderator', 'user']);
  const [{ role: given }] = await db.owner`SELECT role FROM ub.users WHERE id = ${user.id}`;
  assert.equal(given, 'moderator,user');
  assert.equal((await role({ role: 'moderator', granted: false })).status, 204);
  const [revoked] = await json(`/api/admin/users?search=${encodeURIComponent(user.email)}`);
  assert.deepEqual(revoked.roles, ['user']);

  // Refused: a bad body, a role name SQL refuses, a user that doesn't exist.
  assert.equal((await role({ role: 'moderator' })).status, 400);
  assert.equal((await role({ role: 'Not A Role', granted: true })).status, 400);
  const missing = await call(`/api/admin/users/${randomUUID()}/roles`, {
    method: 'POST',
    body: JSON.stringify({ role: 'admin', granted: true }),
  });
  assert.equal(missing.status, 404);
  assert.equal((await call('/api/admin/users/nope/roles', { method: 'POST', body: '{}' })).status, 400);
  // Over backend.max-body-size-kb.
  assert.equal((await role({ role: 'x'.repeat(1024 * 1024), granted: true })).status, 413);
});

test("users: one of external mode has roles here too, or null when the login server's tokens have them", async () => {
  const email = `external-${randomUUID()}@example.com`;
  await db.owner`
    WITH made AS (INSERT INTO ub.users (name, email, email_verified, role) VALUES ('', ${email}, true, 'user') RETURNING id)
    INSERT INTO ub.accounts (user_id, provider_id, account_id, updated_at) SELECT id, 'external', id::text, now() FROM made`;
  const path = `/api/admin/users?search=${encodeURIComponent(email)}`;
  const [found] = await json(path);
  assert.deepEqual([found.external, found.roles], [true, ['user']]);

  const provider = new FakeOidcProvider();
  await provider.start();
  try {
    const external = await start({
      env: {
        ...db.env(),
        'jobs.concurrency': '0',
        'auth.mode': 'external',
        'auth.external.issuer': provider.issuer,
        'auth.external.audience': 'api',
        'auth.external.client-id': 'web',
        'auth.external.scope': 'openid',
        'auth.external.roles-claim': 'groups',
      },
    });
    try {
      const sub = randomUUID();
      const claims = { sub, aud: 'api', email: `${sub}@example.com`, email_verified: true, groups: ['admin'] };
      const [inTokens] = (await (await call(path, {}, provider.accessToken(claims), external)).json()) as { roles: unknown }[];
      assert.equal(inTokens!.roles, null);
    } finally {
      await external.close();
    }
  } finally {
    await provider.stop();
  }
});

test('users: who is banned, why and until when; over, it no longer shows', async () => {
  const user = await signup();
  const found = async () => {
    const [{ banned, banReason, banExpires }] = await json(`/api/admin/users?search=${encodeURIComponent(user.email)}`);
    return { banned, banReason, banExpires };
  };
  assert.deepEqual(await found(), { banned: false, banReason: null, banExpires: null });
  const ban = (until: string | null) =>
    db.owner`UPDATE ub.users SET banned = true, ban_reason = 'Spam', ban_expires = ${until} WHERE id = ${user.id}`;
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

  const jobs = await json('/api/admin/jobs?exclude=send_email');
  assert.ok(jobs.some((j: any) => j.id === Number(failed) && j.lastError === 'it broke'));
  assert.ok(!jobs.some((j: any) => j.kind === 'send_email'));
  const emails = await json('/api/admin/jobs?kind=send_email');
  const sent = emails.find((j: any) => j.id === Number(email));
  assert.deepEqual(sent.payload, { to: 'a@example.com', subject: 'Hello' });
  assert.deepEqual(
    (await json('/api/admin/jobs?status=failed')).map((j: any) => j.status).filter((s: string) => s !== 'failed'),
    [],
  );
  assert.equal((await call('/api/admin/jobs?status=lost')).status, 400);

  assert.equal((await call(`/api/admin/jobs/${failed}/retry`, { method: 'POST' })).status, 204);
  const [job] = await db.owner`SELECT status, attempts, finished_at FROM ub.jobs WHERE id = ${failed}`;
  assert.deepEqual({ ...job }, { status: 'pending', attempts: 0, finished_at: null });
  // Only a failed job.
  assert.equal((await call(`/api/admin/jobs/${failed}/retry`, { method: 'POST' })).status, 404);
  assert.equal((await call('/api/admin/jobs/abc/retry', { method: 'POST' })).status, 400);
});

test('schedules and files', async () => {
  await db.owner`SELECT ub.schedule_job('admin_nightly', '0 3 * * *', 'admin_test')`;
  const schedules = await json('/api/admin/schedules');
  assert.ok(schedules.some((s: any) => s.name === 'admin_nightly' && s.cron === '0 3 * * *'));

  const user = await signup();
  await db.owner`INSERT INTO ub.files (owner_id, name, path, size, content_type)
    VALUES (${user.id}, 'report.pdf', ${`${user.id}/report.pdf`}, 2048, 'application/pdf')`;
  const files = await json('/api/admin/files');
  const file = files.find((f: any) => f.ownerEmail === user.email);
  assert.equal(file.name, 'report.pdf');
  assert.equal(file.size, 2048);
});
