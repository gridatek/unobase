/**
 * App roles (docs/auth/authentication.md, "Roles") on a real server, PostgreSQL migrated by Flyway with the demo's db/
 * folder (its local seed makes admin@demo.localhost an admin). Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';

import type { TransactionSql } from '@unobase/core';
import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';


const PASSWORD = 'correct-horse-battery';

let db: Database;
let server: RunningServer;

before(async () => {
  db = await startDatabase();
  server = await start({
    env: db.env(),
    configure: (app, ub) => {
      // A project route for one role.
      app.get('/custom/moderation', (c) => {
        ub.hasRoleOrThrow('moderator');
        return c.json({ moderator: ub.getCurrentUserOrThrow().email });
      });
    },
  });
});

after(async () => {
  await server?.close();
  await db?.stop();
});

type TestResponse = Omit<Response, 'json'> & { json(): Promise<any> };

function call(method: string, path: string, token?: string, body?: unknown): Promise<TestResponse> {
  const headers: Record<string, string> = { Origin: 'http://localhost:10100' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(`http://localhost:${server.port}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  }) as Promise<TestResponse>;
}

async function login(email: string): Promise<string> {
  const response = await call('POST', '/api/auth/sign-in/email', undefined, { email, password: PASSWORD });
  assert.equal(response.status, 200);
  return response.headers.get('set-auth-token')!;
}

async function signup(): Promise<{ id: string; email: string; token: string }> {
  const email = `user-${randomUUID()}@example.com`;
  const response = await call('POST', '/api/auth/sign-up/email', undefined, { email, password: PASSWORD, name: '' });
  assert.equal(response.status, 200);
  return { id: (await response.json()).user.id, email, token: response.headers.get('set-auth-token')! };
}

/** The user of a session, as Better Auth's client reads it. */
const userOf = async (token: string) => (await (await call('GET', '/api/auth/get-session', token)).json()).user;

const grant = (userId: string, role: string) => db.owner`SELECT ub.grant_role(${userId}, ${role})`;

describe('roles', () => {
  test('the session lists the roles, given from SQL; a session sees a new role at once', async () => {
    const user = await signup();
    assert.deepEqual((await userOf(user.token)).roles, ['user']);
    await grant(user.id, 'moderator');
    await grant(user.id, 'editor');
    await grant(user.id, 'editor'); // already has it: nothing
    const { role, roles } = await userOf(user.token);
    assert.deepEqual(roles, ['editor', 'moderator', 'user']);
    assert.equal(role, 'editor,moderator,user', "Better Auth's own field");

    assert.deepEqual((await userOf(await login(user.email))).roles, ['editor', 'moderator', 'user']);

    await db.owner`SELECT ub.revoke_role(${user.id}, 'editor')`;
    assert.deepEqual((await userOf(user.token)).roles, ['moderator', 'user']);
  });

  test('ub.has_role() and ub.roles() in SQL, for the current user', async () => {
    const user = await signup();
    await grant(user.id, 'moderator');
    const [row] = await server.db.asUser(
      user.id,
      (sql) =>
        sql`SELECT ub.has_role('moderator') AS moderator, ub.has_role('admin') AS admin, ub.roles() AS roles`,
    );
    assert.deepEqual({ ...row }, { moderator: true, admin: false, roles: ['moderator', 'user'] });
    const [anonymous] = await server.db.asUser(
      null,
      (sql) => sql`SELECT ub.has_role('moderator') AS moderator, ub.roles() AS roles`,
    );
    assert.deepEqual({ ...anonymous }, { moderator: false, roles: [] });
  });

  test('ub.is_authenticated() and ub.is_anonymous(): a user, a visitor, and neither outside a request', async () => {
    const user = await signup();
    const who = async (sql: TransactionSql) => ({ ...(await sql`SELECT ub.is_authenticated() AS authenticated, ub.is_anonymous() AS anonymous`)[0] });
    assert.deepEqual(await server.db.asUser(user.id, who), { authenticated: true, anonymous: false });
    assert.deepEqual(await server.db.asUser(null, who), { authenticated: false, anonymous: true });
    // The backend's own work has no user either, but it is no visitor.
    assert.deepEqual(await server.db.asSystem(who), { authenticated: false, anonymous: false });
  });

  test('ub.has_role_or_throw(): nothing with the role; without it, the error of hasRoleOrThrow', async () => {
    const user = await signup();
    await grant(user.id, 'moderator');
    const need = (role: string | null) => (sql: TransactionSql) => sql`SELECT ub.has_role_or_throw(${role})`;
    await server.db.asUser(user.id, need('moderator'));
    const refused = { code: '42501', message: 'This needs the admin role' };
    await assert.rejects(server.db.asUser(user.id, need('admin')), refused);
    await assert.rejects(server.db.asUser(null, need('admin')), refused);
    await assert.rejects(server.db.asSystem(need('admin')), refused);
    // No role named (a variable left null): refused, not let through.
    await assert.rejects(server.db.asUser(user.id, need(null)), { code: '42501' });
  });

  test('ub.has_role_or_throw() in a LANGUAGE sql function: a statement of its own (docs/auth/authentication.md, "Roles")', async () => {
    const user = await signup();
    await db.owner.unsafe(`
      CREATE FUNCTION fn.moderators_only() RETURNS SETOF text LANGUAGE sql STABLE AS $$
          SELECT ub.has_role_or_throw('moderator');
          SELECT 'secret';
      $$`);
    try {
      const read = () => server.db.asUser(user.id, async (sql) => (await sql`SELECT * FROM fn.moderators_only() AS line`).map((row) => row['line']));
      await assert.rejects(read(), { code: '42501', message: 'This needs the moderator role' });
      await grant(user.id, 'moderator');
      assert.deepEqual(await read(), ['secret']);
    } finally {
      await db.owner`DROP FUNCTION fn.moderators_only()`;
    }
  });

  test('requests cannot give themselves a role', async () => {
    const user = await signup();
    await assert.rejects(
      server.db.asUser(user.id, (sql) => sql`SELECT ub.grant_role(${user.id}, 'admin')`),
      /permission denied/,
    );
    await assert.rejects(
      server.db.asUser(user.id, (sql) => sql`UPDATE ub.users SET role = 'admin' WHERE id = ${user.id}`),
      /permission denied/,
    );
    // Nor through Better Auth's endpoints: the field isn't theirs to give.
    assert.equal((await call('POST', '/api/auth/update-user', user.token, { role: 'admin' })).status, 400);
    const signedUp = await call('POST', '/api/auth/sign-up/email', undefined, {
      email: `user-${randomUUID()}@example.com`, password: PASSWORD, name: '', role: 'admin',
    });
    assert.equal(signedUp.status, 400);
    // Not exposed at /api/rpc either: only the fn schema is.
    assert.equal(
      (await call('POST', '/api/rpc/grant_role', user.token, { user_id: user.id, role_name: 'admin' })).status,
      404,
    );
    assert.deepEqual((await userOf(user.token)).roles, ['user']);
  });

  test('role names are lowercase words', async () => {
    const user = await signup();
    for (const name of ['Admin', '', 'editor,admin', null]) {
      await assert.rejects(grant(user.id, name as string), { code: '22023', message: /^A role is a lowercase word/ }, String(name));
    }
    assert.deepEqual((await userOf(user.token)).roles, ['user']);
  });

  test('a role for a user who is not there: an error, not nothing', async () => {
    await assert.rejects(grant(randomUUID(), 'editor'), { code: 'P0002', message: /^No user / });
    await assert.rejects(db.owner`SELECT ub.revoke_role(${randomUUID()}, 'editor')`, { code: 'P0002' });
  });

  test('hasRoleOrThrow in a project route: 401, 403, then allowed', async () => {
    assert.equal((await call('GET', '/custom/moderation')).status, 401);
    const user = await signup();
    const refused = await call('GET', '/custom/moderation', user.token);
    assert.equal(refused.status, 403);
    assert.deepEqual(await refused.json(), { error: 'forbidden', message: 'This needs the moderator role' });
    await grant(user.id, 'moderator');
    assert.deepEqual(await (await call('GET', '/custom/moderation', user.token)).json(), { moderator: user.email });
  });

  test("the demo's admin-only function, and its local admin account", async () => {
    const user = await signup();
    const refused = await call('POST', '/api/rpc/admin_overview', user.token, {});
    assert.equal(refused.status, 403);
    assert.equal((await refused.json()).message, 'This needs the admin role');
    // A visitor isn't told it is for admins: like every function without @public, it needs a login.
    assert.equal((await call('POST', '/api/rpc/admin_overview', undefined, {})).status, 401);

    const admin = await login('admin@demo.localhost');
    const me = await userOf(admin);
    assert.deepEqual([me.roles, me.emailVerified], [['admin'], true]);
    const overview = await call('POST', '/api/rpc/admin_overview', admin, {});
    assert.equal(overview.status, 200);
    const figures = await overview.json();
    const [counts] = await db.owner`SELECT (SELECT count(*) FROM ub.users)::int AS users,
      (SELECT count(*) FROM public.projects)::int AS projects`;
    assert.deepEqual(figures, { users: counts!.users, projects: counts!.projects });
  });

  test('ub.user_email(): for the user themselves, a caller with the role, or outside a request', async () => {
    const buyer = await signup();
    const other = await signup();
    const admin = await signup();
    await grant(admin.id, 'admin');
    const email = (as: string | null, role: string | null = null) =>
      server.db
        .asUser(as, (sql) => sql`SELECT ub.user_email(${buyer.id}, ${role}) AS email`)
        .then(([row]) => row!.email);

    assert.equal(await email(buyer.id), buyer.email);
    assert.equal(await email(other.id), null);
    assert.equal(await email(other.id, 'admin'), null, 'another user, without the role');
    assert.equal(await email(admin.id), null, 'the role only counts when asked for');
    assert.equal(await email(admin.id, 'admin'), buyer.email);
    assert.equal(await email(null, 'admin'), null, 'anonymous');
    // Outside a request: the backend's own account (a job without a user).
    const [system] = await server.db.asSystem((sql) => sql`SELECT ub.user_email(${buyer.id}) AS email`);
    assert.equal(system!.email, buyer.email);
    // From a project's SECURITY DEFINER function, the request's role still counts.
    await db.owner`CREATE FUNCTION public.email_as_owner(id uuid) RETURNS text LANGUAGE sql SECURITY DEFINER
      AS $$ SELECT ub.user_email(id) $$`;
    const [nested] = await server.db.asUser(
      other.id,
      (sql) => sql`SELECT public.email_as_owner(${buyer.id}) AS email`,
    );
    assert.equal(nested!.email, null);
    const [unknown] = await server.db.asSystem((sql) => sql`SELECT ub.user_email(${randomUUID()}) AS email`);
    assert.equal(unknown!.email, null);
  });
});
