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
  const answer = await role({ role: 'moderator', granted: true });
  assert.deepEqual([answer.status, await answer.json()], [200, { roles: ['moderator', 'user'] }]);
  const [granted] = await json(`/api/admin/users?search=${encodeURIComponent(user.email)}`);
  assert.deepEqual(granted.roles, ['moderator', 'user']);
  const [{ role: given }] = await db.owner`SELECT role FROM ub.users WHERE id = ${user.id}`;
  assert.equal(given, 'moderator,user');
  // The others stay, whoever gave them in between.
  await db.owner`SELECT ub.grant_role(${user.id}::uuid, 'support')`;
  assert.deepEqual(await (await role({ role: 'moderator', granted: false })).json(), { roles: ['support', 'user'] });
  await db.owner`SELECT ub.revoke_role(${user.id}::uuid, 'support')`;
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
  // Over max-body-size-kb.
  assert.equal((await role({ role: 'x'.repeat(1024 * 1024), granted: true })).status, 413);
});

test('roles: the last admin stays one', async () => {
  const { id, token } = await signup();
  await db.owner`SELECT ub.grant_role(${id}::uuid, 'admin')`;
  const leave = () =>
    call(`/api/admin/users/${id}/roles`, { method: 'POST', body: JSON.stringify({ role: 'admin', granted: false }) }, token);
  await db.owner`UPDATE ub.users SET banned = true WHERE id <> ${id} AND 'admin' = ANY (string_to_array(role, ','))`;
  try {
    const refused = await leave();
    assert.equal(refused.status, 409);
    assert.match(((await refused.json()) as { message: string }).message, /last admin/);
    assert.equal((await call('/api/admin/overview', {}, token)).status, 200);
  } finally {
    await db.owner`UPDATE ub.users SET banned = false WHERE banned`;
  }
  assert.equal((await leave()).status, 200, 'not the last');
  assert.equal((await call('/api/admin/overview', {}, token)).status, 403);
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
      const token = provider.accessToken(claims);
      const [inTokens] = (await (await call(path, {}, token, external)).json()) as { roles: unknown }[];
      assert.equal(inTokens!.roles, null);
      // Given here, it would count for nothing.
      const body = JSON.stringify({ role: 'moderator', granted: true });
      const refused = await call(`/api/admin/users/${found.id}/roles`, { method: 'POST', body }, token, external);
      assert.equal(refused.status, 409);
      assert.match(((await refused.json()) as { message: string }).message, /auth\.external\.roles-claim/);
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

  const { jobs } = await json('/api/admin/jobs?exclude=send_email');
  // Without its payload: it may be large, or private.
  assert.ok(jobs.some((j: any) => j.id === Number(failed) && j.lastError === 'it broke' && j.email === null && !('payload' in j)));
  assert.ok(!jobs.some((j: any) => j.kind === 'send_email'));
  const { jobs: emails } = await json('/api/admin/jobs?kind=send_email');
  const sent = emails.find((j: any) => j.id === Number(email));
  assert.deepEqual(sent.email, { to: 'a@example.com', subject: 'Hello' });
  // One of the builder's own: its subject is written when it is sent.
  await db.owner`SELECT ub.send_template('a@example.com', 'new-order', '{"order": 1042}')`;
  const { jobs: [own] } = await json('/api/admin/jobs?kind=send_email');
  assert.deepEqual(own.email, { to: 'a@example.com', subject: 'new-order' });
  assert.deepEqual(
    (await json('/api/admin/jobs?status=failed')).jobs.map((j: any) => j.status).filter((s: string) => s !== 'failed'),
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

/** Every page of a list, from the newest: the ids of each. */
async function pages(path: string, rows: string): Promise<unknown[][]> {
  const found: unknown[][] = [];
  for (let before = ''; ; ) {
    const page = await json(`${path}&before=${encodeURIComponent(before)}`);
    found.push(page[rows].map(({ id }: { id: unknown }) => id));
    if (page.older === null) return found;
    before = page.older;
  }
}

test('jobs: the newest 100, then the older ones; the emails to an address', async () => {
  const added = await db.owner<{ id: number }[]>`
    INSERT INTO ub.jobs (kind, run_as) SELECT 'paged', 'system' FROM generate_series(1, 200) RETURNING id`;
  const found = await pages('/api/admin/jobs?kind=paged', 'jobs');
  assert.deepEqual(found.map((page) => page.length), [100, 100]);
  assert.deepEqual(found.flat(), added.map(({ id }) => Number(id)).sort((a, b) => b - a));
  assert.equal((await call('/api/admin/jobs?before=yesterday')).status, 400);

  await db.owner`
    INSERT INTO ub.jobs (kind, payload, run_as)
    SELECT 'send_email', jsonb_build_object('to', who || '@example.com', 'subject', 'Hi', 'text', ''), 'system'
    FROM unnest(ARRAY['grace', 'g_ace', 'linus']) who`;
  const to = async (part: string) => (await json(`/api/admin/jobs?kind=send_email&to=${part}`)).jobs.map((j: any) => j.email.to);
  assert.deepEqual(await to('GRACE@'), ['grace@example.com']);
  assert.deepEqual(await to('g_ace'), ['g_ace@example.com'], 'a character, not a wildcard');
});

test('jobs: all the failed ones run again, of a kind, all but one, or to an address', async () => {
  await db.owner`DELETE FROM ub.jobs`;
  const add = (kind: string, status: string, key: string | null = null, to = 'a@example.com') => db.owner`
    INSERT INTO ub.jobs (kind, payload, run_as, status, attempts, unique_key, finished_at)
    VALUES (${kind}, jsonb_build_object('to', ${to}::text), 'system', ${status}, 5, ${key}, CASE WHEN ${status} = 'failed' THEN now() END)`;
  for (let i = 0; i < 3; i++) await add('report', 'failed');
  await add('report', 'done');
  // One key: only one can wait. The newest of them, or the one that waits already.
  for (let i = 0; i < 2; i++) await add('sync', 'failed', 'sync:1');
  await add('sync', 'failed', 'sync:2');
  await add('sync', 'pending', 'sync:2');
  await add('send_email', 'failed');
  await add('send_email', 'failed', null, 'b@example.com');

  const retry = async (query: string) => {
    const answer = await call(`/api/admin/jobs/retry?${query}`, { method: 'POST' });
    assert.equal(answer.status, 200);
    return ((await answer.json()) as { retried: number }).retried;
  };
  const states = async () =>
    (await db.owner`SELECT kind, status, count(*)::int AS n FROM ub.jobs GROUP BY 1, 2 ORDER BY 1, 2`).map((r) => `${r['n']} ${r['kind']} ${r['status']}`);
  assert.equal(await retry('kind=send_email&to=b@'), 1);
  assert.equal(await retry('exclude=send_email'), 4);
  assert.deepEqual(await states(), ['1 report done', '3 report pending', '1 send_email failed', '1 send_email pending', '2 sync failed', '2 sync pending']);
  assert.equal(await retry('kind=send_email'), 1);
  assert.equal(await retry('kind=send_email'), 0);
  assert.equal((await db.owner`SELECT 1 FROM ub.jobs WHERE status = 'pending' AND kind <> 'sync' AND attempts <> 0`).length, 0);

  // Alone: said in words.
  const [{ id }] = await db.owner`SELECT id FROM ub.jobs WHERE unique_key = 'sync:2' AND status = 'failed'`;
  const waiting = await call(`/api/admin/jobs/${id}/retry`, { method: 'POST' });
  assert.equal(waiting.status, 409);
  assert.deepEqual(await waiting.json(), { error: 'conflict', message: 'Another job with its unique key is already waiting: that one runs' });
});

test('schedules and files', async () => {
  await db.owner`SELECT ub.schedule_job('admin_nightly', '0 3 * * *', 'admin_test')`;
  const schedules = await json('/api/admin/schedules');
  assert.ok(schedules.some((s: any) => s.name === 'admin_nightly' && s.cron === '0 3 * * *'));

  const user = await signup();
  await db.owner`INSERT INTO ub.files (owner_id, name, path, store, size, content_type)
    VALUES (${user.id}, 'report.pdf', ${`${user.id}/report.pdf`}, 'local', 2048, 'application/pdf')`;
  const { files } = await json(`/api/admin/files?owner=${user.email.toUpperCase()}`);
  assert.deepEqual(files.map((f: any) => [f.ownerEmail, f.name, f.size]), [[user.email, 'report.pdf', 2048]]);
  const [picture] = await db.owner`INSERT INTO ub.files (name, path, store, size, content_type, public)
    VALUES ('product.webp', gen_random_uuid(), 'local/public', 512, 'image/webp', true) RETURNING id`;
  const all = await json('/api/admin/files');
  assert.equal(all.files.find((f: any) => f.id === picture!.id).ownerEmail, null);
});

test('files: the newest 100, then the older ones, those of one instant too', async () => {
  const user = await signup();
  const added = await db.owner<{ id: string }[]>`
    INSERT INTO ub.files (owner_id, name, path, store, size, content_type, created_at)
    SELECT ${user.id}, n || '.txt', ${user.id} || '/' || n, 'local', 1, 'text/plain', now() - make_interval(days => n / 150)
    FROM generate_series(1, 250) n RETURNING id`;
  const found = await pages(`/api/admin/files?owner=${user.email}`, 'files');
  assert.deepEqual(found.map((page) => page.length), [100, 100, 50]);
  assert.deepEqual(new Set(found.flat()), new Set(added.map(({ id }) => id)));
  for (const before of ['x', '2026-01-01T00:00:00Z_x', 'x_00000000-0000-0000-0000-000000000000']) {
    assert.equal((await call(`/api/admin/files?before=${before}`)).status, 400, before);
  }
});

/** While a migration holds a table, say. */
async function whileLocked(table: string, work: () => Promise<void>): Promise<void> {
  const lock = await db.owner.reserve();
  try {
    await lock.unsafe(`BEGIN; LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
    await work();
  } finally {
    await lock`ROLLBACK`;
    lock.release();
  }
}

test('what an admin left stops: the others go on', async () => {
  await whileLocked('ub.files', async () => {
    const left = new AbortController();
    const headers = { Authorization: `Bearer ${admin}` };
    // More than the pool has connections.
    const asked = Array.from({ length: 15 }, () =>
      fetch(`http://localhost:${server.port}/api/admin/overview`, { headers, signal: left.signal }).catch(() => null),
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    left.abort();
    await Promise.all(asked);
    const began = Date.now();
    assert.equal((await call('/api/admin/users')).status, 200);
    assert.ok(Date.now() - began < 2000, `${Date.now() - began} ms`);
  });
});

test('at most function-timeout-seconds, then a 504', async () => {
  const hasty = await start({ env: { ...db.env(), 'jobs.concurrency': '0', 'function-timeout-seconds': '1' } });
  try {
    await whileLocked('ub.files', async () => {
      for (const path of ['overview', 'files']) assert.equal((await call(`/api/admin/${path}`, {}, admin, hasty)).status, 504, path);
    });
  } finally {
    await hasty.close();
  }
});

test('bulk retry leaves a job alone when another retry has already finished it', async () => {
  const [job] = await db.owner`
    INSERT INTO ub.jobs (kind, run_as, status) VALUES ('overlap', 'system', 'failed') RETURNING id`;
  let retry!: Promise<Response>;
  await db.owner.begin(async (sql) => {
    await sql`UPDATE ub.jobs SET status = 'done', finished_at = now() WHERE id = ${job!.id}`;
    retry = call('/api/admin/jobs/retry?kind=overlap', { method: 'POST' });
    // The bulk statement sees the old failure and waits for this transaction to commit.
    for (let i = 0; i < 100; i++) {
      const [waiting] = await sql`
        SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))`;
      if (waiting) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.fail('bulk retry did not wait for the job');
  });
  assert.deepEqual(await (await retry).json(), { retried: 0 });
  const [after] = await db.owner`SELECT status FROM ub.jobs WHERE id = ${job!.id}`;
  assert.equal(after!.status, 'done');
});

/** An admin who may read the tables, with the right that only SQL gives. */
async function tableReader() {
  const user = await signup();
  await db.owner`SELECT ub.grant_role(${user.id}::uuid, 'admin'), ub.grant_role(${user.id}::uuid, 'read_tables')`;
  const read = (name: string, query: Record<string, string> = {}) =>
    call(`/api/admin/tables/${encodeURIComponent(name)}?${new URLSearchParams(query)}`, {}, user.token);
  /** The rows of a table, as this page shows them: a text for each column. */
  const rows = async (name: string, query: Record<string, string> = {}) => {
    const response = await read(name, query);
    assert.equal(response.status, 200, `${name}: ${await response.clone().text()}`);
    return (await response.json()) as { columns: { name: string; type: string; key: boolean }[]; rows: (string | null)[][]; next: string | null };
  };
  const refusal = async (name: string, query: Record<string, string> = {}) => {
    const response = await read(name, query);
    return [response.status, ((await response.json()) as { error: string }).error];
  };
  return { ...user, rows, refusal };
}

/** A table whose policy shows each user their own notes: two of Ada's, one of Bob's. */
async function notes() {
  const [ada, bob] = [await signup(), await signup()];
  const table = `notes_${randomUUID().slice(0, 8)}`;
  await db.owner.unsafe(`
    CREATE TABLE public.${table} (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, user_id uuid, note text);
    ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;
    CREATE POLICY own_notes ON public.${table} USING (user_id = ub.user_id());
    GRANT SELECT ON public.${table} TO ub_caller;
    INSERT INTO public.${table} (user_id, note) VALUES ('${ada.id}', 'one'), ('${bob.id}', 'two'), ('${ada.id}', 'three')`);
  return { ada, bob, table, name: `public.${table}` };
}

test("tables: for an admin with the read_tables role too; the project's, never the framework's", async () => {
  const { name, table } = await notes();
  const plain = await signup();
  await db.owner`SELECT ub.grant_role(${plain.id}::uuid, 'read_tables')`;
  const reader = await tableReader();
  for (const path of ['/api/admin/tables', `/api/admin/tables/${name}`]) {
    assert.equal((await call(path, {}, null)).status, 401, `${path}, not logged in`);
    assert.equal((await call(path, {}, plain.token)).status, 403, `${path}, without the admin role`);
    const refused = await call(path, {}, admin);
    assert.deepEqual([refused.status, ((await refused.json()) as { message: string }).message], [403, 'This needs the read_tables role'], path);
  }

  await db.owner.unsafe(`CREATE TABLE public.open_${table} (id int PRIMARY KEY); INSERT INTO public.open_${table} VALUES (1), (2); ANALYZE public.open_${table}`);
  const list = (await (await call('/api/admin/tables', {}, reader.token)).json()) as { name: string }[];
  const names = list.map((found) => found.name);
  assert.deepEqual(names, [...names].sort());
  assert.deepEqual(list.find((found) => found.name === name), { name, rows: null, rowLevelSecurity: true });
  assert.deepEqual(list.find((found) => found.name === `public.open_${table}`), { name: `public.open_${table}`, rows: 2, rowLevelSecurity: false });
  assert.deepEqual(names.filter((found) => /^(ub|pg_catalog|information_schema)\.|flyway/.test(found)), []);
  for (const hidden of ['ub.accounts', 'ub.users', 'pg_catalog.pg_authid', 'public.flyway_schema_history', 'nothing', 'public.x"; DROP TABLE y; --']) {
    assert.deepEqual(await reader.refusal(hidden), [404, 'not_found'], hidden);
  }
});

test("a table's rows: everyone's, then what its policies show to a user and to a visitor", async () => {
  const { ada, name } = await notes();
  const { rows, refusal } = await tableReader();
  const all = await rows(name);
  assert.deepEqual(all.columns, [
    { name: 'id', type: 'bigint', key: true },
    { name: 'user_id', type: 'uuid', key: false },
    { name: 'note', type: 'text', key: false },
  ]);
  assert.deepEqual(all.rows.map(([, , note]) => note), ['three', 'two', 'one'], 'the last key first');
  assert.equal(all.next, null);
  assert.deepEqual((await rows(name, { as: ada.email.toUpperCase() })).rows, [['3', ada.id, 'three'], ['1', ada.id, 'one']]);
  assert.deepEqual((await rows(name, { as: 'visitor' })).rows, []);
  assert.deepEqual(await refusal(name, { as: 'nobody@example.com' }), [404, 'not_found']);
});

test('as a user: with the second step they have passed, and only the columns that requests may read', async () => {
  const { ada, name, table } = await notes();
  const { rows } = await tableReader();
  await db.owner.unsafe(`
    ALTER POLICY own_notes ON public.${table} USING (user_id = ub.user_id() AND ub.two_factor());
    REVOKE SELECT ON public.${table} FROM ub_caller;
    GRANT SELECT (id, note) ON public.${table} TO ub_caller`);
  assert.deepEqual((await rows(name, { as: ada.email })).rows, []);
  await db.owner`UPDATE ub.users SET two_factor_enabled = true WHERE id = ${ada.id}`;
  const seen = await rows(name, { as: ada.email });
  assert.deepEqual(seen.columns.map((column) => column.name), ['id', 'note']);
  assert.deepEqual(seen.rows, [['3', 'three'], ['1', 'one']]);

  await db.owner.unsafe(`REVOKE SELECT (id, note) ON public.${table} FROM ub_caller`);
  assert.deepEqual(await rows(name, { as: ada.email }), { columns: [], rows: [], next: null });
  assert.equal((await rows(name)).rows.length, 3, 'everyone\'s are still there');
});

test('a table, 100 rows at a time: by a key of two columns, one whose capitals count for nothing, each row once', async () => {
  const table = `places_${randomUUID().slice(0, 8)}`;
  await db.owner.unsafe(`
    CREATE EXTENSION IF NOT EXISTS citext;
    CREATE TABLE public.${table} (city citext, n int, PRIMARY KEY (city, n));
    INSERT INTO public.${table}
    SELECT CASE WHEN n % 2 = 0 THEN c ELSE upper(c) END, n FROM unnest(ARRAY['Oslo', 'Rome, "x"']) c, generate_series(1, 120) n`);
  const { rows, refusal } = await tableReader();
  const found: string[] = [];
  const sizes: number[] = [];
  let next: string | null = '';
  while (next !== null) {
    const page = await rows(`public.${table}`, next ? { after: next } : {});
    found.push(...page.rows.map((row) => row.join(' ')));
    sizes.push(page.rows.length);
    next = page.next;
  }
  assert.deepEqual(sizes, [100, 100, 40]);
  assert.equal(new Set(found).size, 240);
  assert.deepEqual([found[0], found.at(-1)], ['Rome, "x" 120', 'OSLO 1']);
  for (const after of ['nothing', '["Oslo"]', '["Oslo","a"]', '["Oslo",null]', '{"0":"Oslo"}']) {
    assert.deepEqual(await refusal(`public.${table}`, { after }), [400, 'invalid_after'], after);
  }
});

test('a table without a primary key, a name in capitals, and values as PostgreSQL writes them, cut when long', async () => {
  const name = `public."Values ${randomUUID().slice(0, 8)}"`;
  await db.owner.unsafe(`
    CREATE TABLE ${name} (big bigint, price numeric, photo bytea, body text, doc jsonb, at timestamptz, none text, "Mine" int[]);
    INSERT INTO ${name} VALUES (9223372036854775807, 0.10, '\\x0102', repeat('é', 1500), '{"a": 1}', '2026-12-31T10:00:00+02', NULL, '{1,2}')`);
  const { rows } = await tableReader();
  assert.deepEqual((await rows(name)).rows, [
    ['9223372036854775807', '0.10', '2 bytes', `${'é'.repeat(1000)}…`, '{"a": 1}', '2026-12-31 08:00:00+00', null, '{1,2}'],
  ]);
  await db.owner.unsafe(`INSERT INTO ${name} (big) SELECT n FROM generate_series(1, 150) n`);
  const some = await rows(name);
  assert.deepEqual([some.rows.length, some.next, some.columns.some(({ key }) => key)], [100, null, false]);
});

test('the read_tables role comes from SQL only: an admin takes it away, and never gives it', async () => {
  const user = await tableReader();
  const change = async (granted: boolean) => {
    const response = await call(`/api/admin/users/${user.id}/roles`, { method: 'POST', body: JSON.stringify({ role: 'read_tables', granted }) });
    return [response.status, await response.json()] as const;
  };
  assert.deepEqual(await change(false), [200, { roles: ['admin', 'user'] }]);
  const [status, body] = await change(true);
  assert.equal(status, 403);
  assert.match((body as { message: string }).message, /SELECT ub\.grant_role/);
  assert.equal((await call('/api/admin/tables', {}, user.token)).status, 403);
});

test("a request never reads past the policies: neither function gives it more than its user's rows", async () => {
  const { ada, name } = await notes();
  const [own] = await server.db.asUser(ada.id, (sql) => sql`SELECT ub.read_table(${name}, NULL, 100) AS found`);
  assert.equal((own!.found as { rows: unknown[] }).rows.length, 2);
  await assert.rejects(
    server.db.asUser(ada.id, (sql) => sql`SELECT ub.read_table_past_policies(${name}, NULL, 100)`),
    { code: '42501' },
  );
});

test("the tables' owner isn't a superuser, as in production: everyone's rows, unless the policies hold the owner too", async () => {
  const { ada, name } = await notes();
  const { rows, refusal } = await tableReader();
  const [{ me }] = await db.owner`SELECT current_user AS me` as unknown as [{ me: string }];
  const owned = (by: string) =>
    db.owner.unsafe(`
      ALTER SCHEMA ub OWNER TO ${by};
      ALTER TABLE ${name} OWNER TO ${by};
      ALTER FUNCTION ub.read_table_past_policies(text, text[], int) OWNER TO ${by}`);
  await db.owner.unsafe('CREATE ROLE plain_owner');
  await owned('plain_owner');
  try {
    assert.equal((await rows(name)).rows.length, 3);
    await db.owner.unsafe(`ALTER TABLE ${name} FORCE ROW LEVEL SECURITY`);
    assert.deepEqual(await refusal(name), [409, 'conflict']);
    assert.equal((await rows(name, { as: ada.email })).rows.length, 2);
  } finally {
    await owned(me);
  }
});
