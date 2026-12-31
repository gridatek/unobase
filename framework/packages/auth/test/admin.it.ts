/**
 * What an admin does with the users (docs/features/admin.md): Better Auth's admin endpoints, called by its own client, on a
 * backend with the admin feature; and what Unobase adds to them. On a real server and PostgreSQL migrated by Flyway with
 * the demo's db/ folder. Needs Docker.
 */
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';

import { allFeatures, type Database, openSocket, type RunningServer, start, startDatabase } from '@unobase/testing';

import { codeFor, Device, emailsTo, enableTwoFactor, socketOf } from './device.ts';

const PASSWORD = 'correct-horse-battery';
const NEW_PASSWORD = 'another-horse-battery';
const APP = 'https://app.example.com';

let db: Database;
let server: RunningServer;
/** The app's backend when the admin runs apart: no admin feature. */
let apart: RunningServer;
let admin: Device;
let adminId: string;

before(async () => {
  db = await startDatabase();
  const env = {
    ...db.env(),
    'frontends.web.url': APP,
    'auth.email-login.enabled': 'true',
    'auth.email-login.signup': 'true',
    'auth.two-factor.enabled': 'true',
    'auth.two-factor.issuer': 'localhost',
    'auth.two-factor.required-roles': 'finance',
  };
  server = await start({
    env,
    configure: (app, ub) => {
      app.post('/api/who-acts', async (c) => {
        const [row] = await ub.db.transaction((sql) => sql`SELECT ub.user_id() AS user, ub.impersonated_by()`);
        return c.json({ ...row, inNode: ub.impersonatedBy() });
      });
    },
  });
  apart = await start({ env, features: allFeatures().filter((feature) => feature.name !== 'admin') });
  ({ browser: admin, id: adminId } = await newAdmin());
});

after(async () => {
  await server?.close();
  await apart?.close();
  await db?.stop();
});

const device = (target = server) => new Device(`http://localhost:${target.port}`, APP);

async function newUser(): Promise<{ id: string; email: string; browser: Device }> {
  const browser = device();
  const email = `user-${randomUUID()}@example.com`;
  const { data, error } = await browser.auth.signUp.email({ email, password: PASSWORD, name: 'Ada' });
  assert.equal(error, null);
  return { id: data!.user.id, email, browser };
}
async function newAdmin() {
  const user = await newUser();
  await db.owner`SELECT ub.grant_role(${user.id}, 'admin')`;
  return user;
}

const subjects = async (address: string) => (await emailsTo(db, address)).map((email) => email.subject);
/** What a call answers, for the tests: its error's code, or null. */
const code = async (call: Promise<{ error: { code?: string; status: number } | null }>) => {
  const { error } = await call;
  return error && (error.code ?? error.status);
};
const me = async (browser: Device) => (await browser.auth.getSession()).data?.user.id;
const signIn = (email: string, password = PASSWORD, browser = device()) => browser.auth.signIn.email({ email, password });
/** The status of a SQL function's call: 200 as a user, 401 without a session. */
const rpc = async (browser: Device) => (await browser.post('/api/rpc/list_my_projects')).status;
const whoActs = async (browser: Device) => (await browser.post('/api/who-acts')).json();

test('for a user with the admin role only', async () => {
  const user = await newUser();
  const calls = (browser: Device) => [
    browser.auth.admin.listUsers({ query: {} }),
    browser.auth.admin.banUser({ userId: adminId }),
    browser.auth.admin.removeUser({ userId: adminId }),
    browser.auth.admin.impersonateUser({ userId: adminId }),
    browser.auth.admin.setRole({ userId: user.id, role: 'admin' }),
  ];
  for (const call of calls(device())) assert.equal((await call).error?.status, 401);
  for (const call of calls(user.browser)) assert.equal((await call).error?.status, 403);
  assert.equal(await rpc(admin), 200);

  const { data } = await admin.auth.admin.listUsers({ query: { searchValue: user.email } });
  assert.deepEqual(data!.users.map((found) => found.id), [user.id]);
});

test('roles: several at once, read by SQL; a name that is no role is refused', async () => {
  const { id, browser } = await newUser();
  const setRole = (role: string | string[]) => admin.auth.admin.setRole({ userId: id, role: role as 'admin' });
  assert.equal(await code(setRole(['moderator', 'editor', 'editor'])), null);
  const { data } = await browser.auth.getSession();
  assert.deepEqual((data!.user as unknown as { roles: string[] }).roles, ['editor', 'moderator']);
  const [row] = await server.db.asUser(id, (sql) => sql`SELECT ub.has_role('editor') AS editor, ub.has_role('admin') AS admin`);
  assert.deepEqual({ ...row }, { editor: true, admin: false });

  for (const wrong of ['Not A Role', ['editor', 'Admin']]) assert.equal(await code(setRole(wrong)), 'INVALID_ROLE');
  const update = admin.auth.admin.updateUser({ userId: id, data: { role: 'Admin' } });
  assert.equal(await code(update), 'INVALID_ROLE');
  assert.equal(await code(setRole([])), null, 'none');
  assert.deepEqual([...(await db.owner`SELECT role FROM ub.users WHERE id = ${id}`)], [{ role: '' }]);
});

test('the last admin stays one: with their role, and their account', async () => {
  const { id, browser } = await newAdmin();
  const setRole = (role: string | string[]) => browser.auth.admin.setRole({ userId: id, role: role as 'admin' });
  // Banned, the others can't help.
  await db.owner`UPDATE ub.users SET banned = true WHERE id <> ${id} AND 'admin' = ANY (string_to_array(role, ','))`;
  try {
    assert.equal(await code(setRole('user')), 'LAST_ADMIN');
    assert.equal(await code(browser.auth.admin.updateUser({ userId: id, data: { role: 'user' } })), 'LAST_ADMIN');
    assert.equal(await code(browser.auth.deleteUser({ password: PASSWORD })), 'LAST_ADMIN');
    assert.equal(await code(setRole(['admin', 'editor'])), null, 'still one');
  } finally {
    await db.owner`UPDATE ub.users SET banned = false WHERE banned`;
  }
  assert.equal(await code(setRole('editor')), null, 'not the last');
});

test('the read_tables role comes from SQL only, and an admin without it takes no account that has it', async () => {
  const { id, email } = await newUser();
  const setRole = (by: Device, role: string[]) => by.auth.admin.setRole({ userId: id, role: role as unknown as 'admin' });
  const refused = 'YOU_ARE_NOT_ALLOWED_TO_CHANGE_USERS_ROLE';
  assert.equal(await code(setRole(admin, ['user', 'read_tables'])), refused);
  assert.equal(await code(admin.auth.admin.updateUser({ userId: id, data: { role: 'read_tables' } })), refused);
  const create = admin.auth.admin.createUser({ email: `new-${randomUUID()}@example.com`, name: '', role: ['read_tables'] as unknown as 'admin' });
  assert.equal(await code(create), refused);

  await db.owner`SELECT ub.grant_role(${id}, 'read_tables')`;
  assert.equal(await code(setRole(admin, ['editor', 'read_tables'])), null, 'the whole list is written: they had it');
  const password = (by: Device, newPassword: string) => by.auth.admin.setUserPassword({ userId: id, newPassword });
  const address = (by: Device) => by.auth.admin.updateUser({ userId: id, data: { email: `taken-${randomUUID()}@example.com` } });
  assert.equal(await code(password(admin, NEW_PASSWORD)), 'YOU_ARE_NOT_ALLOWED_TO_SET_USERS_PASSWORD');
  assert.equal(await code(address(admin)), 'YOU_ARE_NOT_ALLOWED_TO_UPDATE_USERS');
  assert.equal(await code(signIn(email)), null, 'their password is still theirs');

  const reader = await newAdmin();
  await db.owner`SELECT ub.grant_role(${reader.id}, 'read_tables')`;
  assert.equal(await code(password(reader.browser, NEW_PASSWORD)), null, 'an admin who has it too');
  assert.equal(await code(address(reader.browser)), null);
  assert.equal(await code(setRole(admin, ['editor'])), null, 'taken away');
  assert.equal(await code(password(admin, PASSWORD)), null);
});

test("a list that can't be read is an error, not an empty one", async () => {
  const list = (query: object) => admin.auth.admin.listUsers({ query });
  assert.equal(await code(list({ sortBy: 'nope' })), 'FAILED_TO_LIST_USERS');
  assert.equal(await code(list({ filterField: 'id', filterValue: 'not a uuid' })), 'FAILED_TO_LIST_USERS');
  const nobody = await list({ searchValue: 'nobody@nowhere' });
  assert.deepEqual([nobody.error, nobody.data?.users, nobody.data?.total], [null, [], 0]);
  // Better Auth's own default.
  assert.equal(((await list({})).data as { limit?: number }).limit, 100);
});

describe('banning', () => {
  test('someone logged in 150 times: all listed, and out at once', async () => {
    const { id } = await newUser();
    const tokens = Array.from({ length: 150 }, () => randomUUID());
    await db.owner`
      INSERT INTO ub.sessions (user_id, token, expires_at, updated_at)
      SELECT ${id}, token, now() + interval '30 days', now() FROM unnest(${tokens}::text[]) AS token`;
    assert.equal((await admin.auth.admin.listUserSessions({ userId: id })).data!.sessions.length, 151);
    let closed = 0;
    for (const token of tokens) {
      // Signed, as a login gives it: the one of the database opens nothing.
      const signature = createHmac('sha256', db.env()['auth.secret']!).update(token).digest('base64');
      const socket = await openSocket(server.port, { token: encodeURIComponent(`${token}.${signature}`) });
      assert.equal(socket.ready.type, 'ready');
      void socket.closed.then(() => closed++);
    }
    assert.equal(await code(admin.auth.admin.banUser({ userId: id })), null);
    // Long before the connections' next check (30 seconds).
    for (let i = 0; i < 50 && closed < tokens.length; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(closed, tokens.length);
  });

  test('ends the sessions and the open connections at once, and refuses every login, until unbanned', async () => {
    const { id, email, browser } = await newUser();
    // Confirmed: else the code below, the first proof of the address, would take the password away.
    await admin.auth.admin.updateUser({ userId: id, data: { emailVerified: true } });
    const socket = socketOf(browser);
    assert.equal((await socket.next()).type, 'ready');

    assert.equal(await code(admin.auth.admin.banUser({ userId: id, banReason: 'Spam' })), null);
    assert.equal(await rpc(browser), 401);
    // Long before the connection's next check (30 seconds).
    const closed = await Promise.race([socket.closed, new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000))]);
    assert.equal(closed?.code, 4401);

    assert.equal(await code(signIn(email)), 'BANNED_USER');
    // A wrong password says nothing of the ban.
    assert.equal(await code(signIn(email, 'wrong-password')), 'INVALID_EMAIL_OR_PASSWORD');
    // By an emailed code, and where the admin runs apart, too.
    const byCode = device(apart);
    await byCode.auth.emailOtp.sendVerificationOtp({ email, type: 'sign-in' });
    assert.equal(await code(byCode.auth.signIn.emailOtp({ email, otp: await codeFor(db, email) })), 'BANNED_USER');
    assert.equal((await byCode.auth.getSession()).data, null);

    assert.equal(await code(admin.auth.admin.unbanUser({ userId: id })), null);
    assert.equal(await code(signIn(email)), null);
  });

  test('for a time: over, the user logs in again', async () => {
    const { id, email } = await newUser();
    await admin.auth.admin.banUser({ userId: id, banExpiresIn: 3600 });
    assert.equal(await code(signIn(email)), 'BANNED_USER');
    await db.owner`UPDATE ub.users SET ban_expires = now() - interval '1 second' WHERE id = ${id}`;
    assert.equal(await code(signIn(email)), null);
  });
});

test('the sessions of a user: listed, one ended, all ended', async () => {
  const { id, email, browser } = await newUser();
  const phone = device();
  await signIn(email, PASSWORD, phone);
  const sessions = async () => (await admin.auth.admin.listUserSessions({ userId: id })).data!.sessions;
  assert.equal((await sessions()).length, 2);
  const mine = (await phone.auth.getSession()).data!.session.token;
  await admin.auth.admin.revokeUserSession({ sessionToken: mine });
  assert.deepEqual([await rpc(phone), await rpc(browser)], [401, 200]);
  await admin.auth.admin.revokeUserSessions({ userId: id });
  assert.deepEqual([await rpc(browser), (await sessions()).length], [401, 0]);
});

test('a new user: with a password and a role; without one, they choose it with a reset link', async () => {
  const email = `made-${randomUUID()}@example.com`;
  const made = await admin.auth.admin.createUser({ email, password: PASSWORD, name: 'Grace', role: 'admin' });
  assert.equal(made.error, null);
  const { data } = await signIn(email);
  assert.equal(data?.user.id, made.data!.user.id);
  assert.equal(await code(admin.auth.admin.createUser({ email, name: 'Again' })), 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL');
  const wrong = admin.auth.admin.createUser({ email: `x-${email}`, name: 'X', role: 'Not A Role' as 'admin' });
  assert.equal(await code(wrong), 'INVALID_ROLE');

  const other = `made-${randomUUID()}@example.com`;
  assert.equal(await code(admin.auth.admin.createUser({ email: other, name: 'Linus' })), null);
  await device().auth.requestPasswordReset({ email: other });
  const link = new URL(/https?:\/\/\S+/.exec((await emailsTo(db, other)).at(-1)!.text)![0]);
  const token = link.pathname.split('/').at(-1)!;
  assert.equal(await code(device().auth.resetPassword({ token, newPassword: NEW_PASSWORD })), null);
  assert.equal(await code(signIn(other, NEW_PASSWORD)), null);
});

test('a password set by an admin: an email to the user, and the reset links asked before stop working', async () => {
  const { id, email } = await newUser();
  await device().auth.requestPasswordReset({ email });
  const link = new URL(/https?:\/\/\S+/.exec((await emailsTo(db, email)).at(-1)!.text)![0]);
  assert.equal(await code(admin.auth.admin.setUserPassword({ userId: id, newPassword: NEW_PASSWORD })), null);
  assert.equal((await subjects(email)).at(-1), 'Your password was changed');
  assert.equal(await code(signIn(email)), 'INVALID_EMAIL_OR_PASSWORD');
  assert.equal(await code(signIn(email, NEW_PASSWORD)), null);
  const token = link.pathname.split('/').at(-1)!;
  assert.equal(await code(device().auth.resetPassword({ token, newPassword: PASSWORD })), 'INVALID_TOKEN');
});

/** Waits until a file's content is removed: just after its row. */
async function contentGone(path: string): Promise<void> {
  const end = Date.now() + 5000;
  for (;;) {
    const content = await server.storage.get(path).catch(() => null);
    if (!content) return;
    await content.cancel();
    if (Date.now() > end) throw new Error(`The content of ${path} is still in the storage`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

test('removing a user: refused while the project keeps rows of theirs; then their files go too, and an email', async () => {
  const { id, email, browser } = await newUser();
  const form = new FormData();
  form.append('file', new Blob(['hello'], { type: 'text/plain' }), 'hello.txt');
  assert.equal((await browser.fetch('/api/storage/files', { method: 'POST', body: form })).status, 201);
  const [file] = await db.owner<{ path: string }[]>`SELECT path FROM ub.files WHERE owner_id = ${id}`;
  await db.owner`CREATE TABLE public.kept (user_id uuid NOT NULL REFERENCES ub.users (id))`;
  await db.owner`INSERT INTO public.kept VALUES (${id})`;

  // Someone else learns nothing of it.
  const stranger = await newUser();
  assert.equal((await stranger.browser.auth.admin.removeUser({ userId: id })).error?.status, 403);
  assert.equal(await code(admin.auth.admin.removeUser({ userId: id })), 'ACCOUNT_IN_USE');
  assert.equal(await rpc(browser), 200, 'nothing changed');
  assert.ok(await server.storage.get(file!.path));

  await db.owner`DROP TABLE public.kept`;
  assert.equal(await code(admin.auth.admin.removeUser({ userId: id })), null);
  assert.equal(await rpc(browser), 401);
  await contentGone(file!.path);
  assert.equal((await subjects(email)).at(-1), 'Your account was deleted');
  assert.equal(await code(admin.auth.admin.removeUser({ userId: adminId })), 'YOU_CANNOT_REMOVE_YOURSELF');
});

describe('acting as a user', () => {
  test('for SQL too, then back to the admin; never as another admin', async () => {
    const { browser: staff, id: staffId } = await newAdmin();
    const { id, browser } = await newUser();
    assert.equal(await code(staff.auth.admin.impersonateUser({ userId: id })), null);
    assert.equal(await me(staff), id);
    assert.equal(await rpc(staff), 200);
    assert.deepEqual(await whoActs(staff), { user: id, impersonated_by: staffId, inNode: staffId });
    assert.deepEqual(await whoActs(browser), { user: id, impersonated_by: null, inNode: null });
    assert.equal((await staff.auth.admin.listUsers({ query: {} })).error?.status, 403, 'as the user, no admin');
    // Theirs aren't shown the admin's.
    assert.equal((await browser.auth.listSessions()).data!.length, 1);

    assert.equal(await code(staff.auth.admin.stopImpersonating()), null);
    assert.equal(await me(staff), staffId);
    assert.equal(await code(staff.auth.admin.impersonateUser({ userId: adminId })), 'YOU_CANNOT_IMPERSONATE_ADMINS');
  });

  test('logging out while acting: both sessions end', async () => {
    const { browser: staff } = await newAdmin();
    const { id } = await newUser();
    const before = device();
    for (const [name, value] of staff.cookies) before.cookies.set(name, value);
    await staff.auth.admin.impersonateUser({ userId: id });
    assert.notEqual(await me(before), undefined, 'kept, to go back to');
    assert.equal(await code(staff.auth.signOut()), null);
    assert.deepEqual([await me(staff), await me(before)], [undefined, undefined]);
    assert.deepEqual([...staff.cookies.keys()], []);
  });

  test('never as a banned one: the answer is about them, not about the admin', async () => {
    const { id } = await newUser();
    await admin.auth.admin.banUser({ userId: id });
    const { error } = await admin.auth.admin.impersonateUser({ userId: id });
    assert.deepEqual([error?.code, error?.message], ['BANNED_USER', 'This user is banned: lift the ban first']);
    assert.equal(await me(admin), adminId);
  });

  test('as one whose role requires two-factor: nothing is open, but going back is', async () => {
    const { browser: staff, id: staffId } = await newAdmin();
    const { id, browser } = await newUser();
    await enableTwoFactor(db, browser, PASSWORD);
    await db.owner`SELECT ub.grant_role(${id}, 'finance')`;
    await staff.auth.admin.impersonateUser({ userId: id });
    assert.equal(await rpc(staff), 403);
    assert.equal(await code(staff.auth.admin.stopImpersonating()), null);
    assert.equal(await me(staff), staffId);
  });
});

test('where the admin runs apart, the app\'s backend serves none of it', async () => {
  const { id, email } = await newAdmin();
  const user = await newUser();
  const browser = device(apart);
  await signIn(email, PASSWORD, browser);
  assert.equal(await me(browser), id);
  const { admin: calls } = browser.auth;
  for (const call of [
    calls.listUsers({ query: {} }),
    calls.banUser({ userId: user.id }),
    calls.setRole({ userId: user.id, role: 'admin' }),
    calls.impersonateUser({ userId: user.id }),
  ]) {
    assert.equal((await call).error?.status, 404);
  }
});
