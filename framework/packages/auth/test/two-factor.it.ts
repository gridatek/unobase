/**
 * What Unobase adds to Better Auth's two-factor (docs/auth/two-factor.md): roles that require it, the session's flag for SQL
 * (ub.two_factor), turning it off for a user, and the logins that pass it by themselves. The rest is in better-auth.it.ts.
 * On a real server and PostgreSQL migrated by Flyway with the demo's db/ folder. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';

import { allFeatures, type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

import { dbFor } from '../../core/src/db.ts';
import { aMinuteLater, codeFor, Device, emailsTo, enableTwoFactor, socketOf } from './device.ts';
import { totp } from './totp.ts';

const PASSWORD = 'correct-horse-battery';
const APP = 'http://localhost:10100';

let db: Database;
/** auth.two-factor.required-roles=admin */
let server: RunningServer;
/** Two-factor off (the default). */
let off: RunningServer;

before(async () => {
  db = await startDatabase();
  server = await start({
    features: allFeatures([{ name: 'vault', authorize: (_channel, ub) => ub.twoFactor() }]),
    env: {
      ...db.env(),
      'auth.two-factor.enabled': 'true',
      'auth.two-factor.issuer': 'localhost',
      'auth.two-factor.required-roles': 'admin',
      'auth.email-login.enabled': 'true',
      'auth.email-login.signup': 'true',
    },
  });
  off = await start({ env: db.env() });
});

after(async () => {
  await server?.close();
  await off?.close();
  await db?.stop();
});

async function newUser(target = server): Promise<{ id: string; email: string; browser: Device }> {
  const browser = new Device(`http://localhost:${target.port}`, APP);
  const email = `user-${randomUUID()}@example.com`;
  const { data } = await browser.auth.signUp.email({ email, password: PASSWORD, name: '' });
  return { id: data!.user.id, email, browser };
}
async function newAdmin() {
  const admin = await newUser();
  await db.owner`SELECT ub.grant_role(${admin.id}, 'admin')`;
  return admin;
}
const overview = (browser: Device) => browser.post('/api/rpc/admin_overview');

/** Opens the last link sent to an address, in this browser: where it leads. */
async function openLink(browser: Device, email: string): Promise<string> {
  const link = new URL(/https?:\/\/\S+/.exec((await emailsTo(db, email)).at(-1)!.text)![0]);
  const response = await browser.fetch(link.pathname + link.search);
  assert.equal(response.status, 302, await response.text());
  return response.headers.get('location')!;
}

test("an address never confirmed can't turn it on: its owner, back with a password reset, would be locked out", async () => {
  const { email, browser: stranger } = await newUser();
  const refused = await stranger.auth.twoFactor.enable({ password: PASSWORD });
  assert.deepEqual([refused.error?.status, refused.error?.code], [403, 'EMAIL_NOT_VERIFIED']);

  const owner = new Device(stranger.base, APP);
  await owner.auth.requestPasswordReset({ email });
  const token = new URL(await openLink(owner, email)).searchParams.get('token')!;
  assert.equal((await owner.auth.resetPassword({ token, newPassword: 'the-owners-password' })).error, null);
  const { data } = await owner.auth.signIn.email({ email, password: 'the-owners-password' });
  assert.equal(data?.user?.email, email, 'logged in, no code asked');
  // Confirmed by the reset: theirs to turn on.
  assert.equal((await owner.auth.twoFactor.enable({ password: 'the-owners-password' })).error, null);
});

describe('requiring it: auth.two-factor.required-roles', () => {
  test("an admin who hasn't confirmed their address: another link, opened while logged in, then two-factor", async () => {
    const { email, browser } = await newAdmin();
    assert.equal((await browser.auth.twoFactor.enable({ password: PASSWORD })).error?.code, 'EMAIL_NOT_VERIFIED');
    await aMinuteLater(db);
    assert.equal((await browser.auth.sendVerificationEmail({ email })).error, null);
    assert.equal((await emailsTo(db, email)).length, 2);
    assert.equal(await openLink(browser, email), `${APP}/`);
    assert.equal((await browser.auth.twoFactor.enable({ password: PASSWORD })).error, null);
    // The rest still waits for the second step.
    assert.equal((await overview(browser)).status, 403);
  });

  test('an admin without it can only set it up; then everything', async () => {
    const { browser } = await newAdmin();
    const blocked = await overview(browser);
    assert.equal(blocked.status, 403);
    assert.equal(((await blocked.json()) as { error: string }).error, 'two_factor_required');
    assert.deepEqual((await browser.auth.getSession()).data?.user.id !== undefined, true);
    const sessions = await browser.fetch('/api/auth/list-sessions');
    assert.deepEqual([sessions.status, ((await sessions.json()) as { error: string }).error], [403, 'two_factor_required']);
    assert.equal((await browser.auth.admin.listUsers({ query: {} })).error?.status, 403);

    await enableTwoFactor(db, browser, PASSWORD);
    assert.equal((await overview(browser)).status, 200);
    assert.equal((await browser.auth.admin.listUsers({ query: {} })).error, null);
  });

  test('a session that skipped it (a social login, a trusted device) passes it with a code', async () => {
    const { id, browser } = await newAdmin();
    const { secret } = await enableTwoFactor(db, browser, PASSWORD);
    await db.owner`UPDATE ub.sessions SET two_factor = false WHERE user_id = ${id}`;
    assert.equal((await overview(browser)).status, 403);
    assert.equal((await browser.auth.twoFactor.verifyTotp({ code: totp(secret) })).error, null);
    assert.equal((await overview(browser)).status, 200);
  });

  test('realtime too: the connection is refused, by cookie or by token, until the second step', { timeout: 10_000 }, async () => {
    const { browser, email } = await newAdmin();
    const byCookie = socketOf(browser);
    assert.equal((await byCookie.closed).code, 4403);

    const byToken = socketOf(new Device(browser.base, APP));
    await byToken.opened();
    const login = await new Device(browser.base, APP).post('/api/auth/sign-in/email', { email, password: PASSWORD });
    byToken.send({ type: 'auth', token: login.headers.get('set-auth-token')! });
    assert.equal((await byToken.closed).code, 4403);
    assert.deepEqual([byCookie.messages, byToken.messages], [[], []], 'never ready');

    await enableTwoFactor(db, browser, PASSWORD);
    const after = socketOf(browser);
    assert.equal((await after.next()).type, 'ready');
    after.close();
  });

  test('a user who gets the role: the open connection closes at its next check', { timeout: 10_000 }, async () => {
    const { id, browser } = await newUser();
    const socket = socketOf(browser);
    assert.equal((await socket.next()).type, 'ready');

    await db.owner`SELECT ub.grant_role(${id}, 'admin')`;
    await server.realtime.recheckAll();
    assert.equal((await socket.closed).code, 4403);
  });

  test('a second step passed while the connection is open: the rule of a channel knows it at the next check', { timeout: 10_000 }, async () => {
    const { id, browser } = await newUser();
    const socket = socketOf(browser);
    assert.equal((await socket.next()).type, 'ready');
    socket.send({ type: 'join', channel: 'vault' });
    assert.equal((await socket.next()).code, 'channel_forbidden');
    await db.owner`UPDATE ub.sessions SET two_factor = true WHERE user_id = ${id}`;
    await server.realtime.recheckAll();
    socket.send({ type: 'join', channel: 'vault' });
    assert.equal((await socket.next()).type, 'joined');
    socket.close();
  });

  test('users without the role are not asked', async () => {
    assert.equal((await (await newUser()).browser.auth.listSessions()).error, null);
  });
});

test('without a password: turned on and off with a login less than a day old', async () => {
  const browser = new Device(`http://localhost:${server.port}`, APP);
  const email = `user-${randomUUID()}@example.com`;
  await browser.auth.emailOtp.sendVerificationOtp({ email, type: 'sign-in' });
  const { data } = await browser.auth.signIn.emailOtp({ email, otp: await codeFor(db, email) });
  const older = (days: number) =>
    db.owner`UPDATE ub.sessions SET created_at = now() - make_interval(days => ${days}) WHERE user_id = ${data!.user.id}`;
  await older(2);
  const stale = await browser.auth.twoFactor.enable({} as { password: string });
  assert.deepEqual([stale.error?.status, stale.error?.code], [403, 'SESSION_NOT_FRESH']);
  await older(0);
  await enableTwoFactor(db, browser);
  await older(2);
  assert.equal((await browser.auth.twoFactor.disable({} as { password: string })).error?.code, 'SESSION_NOT_FRESH');
});

test('an administrator turns it off in SQL (a lost phone); the user is told', async () => {
  const { id, email, browser } = await newUser();
  await enableTwoFactor(db, browser, PASSWORD);
  await db.owner`SELECT ub.disable_two_factor(${id}, ${APP})`;
  assert.equal((await browser.auth.getSession()).data?.user.twoFactorEnabled, false);
  assert.equal((await emailsTo(db, email)).at(-1)!.subject, 'Two-factor authentication is off');
});

test('wrong codes at once on more sessions than the pool has connections: each is answered', { timeout: 20_000 }, async () => {
  const small = await start({
    env: { ...db.env(), 'db.pool-size': '2', 'auth.two-factor.enabled': 'true', 'auth.two-factor.issuer': 'localhost' },
  });
  const browsers = await Promise.all([1, 2, 3].map(async () => (await newUser(small)).browser));
  for (const browser of browsers) await enableTwoFactor(db, browser, PASSWORD);
  const answers = Promise.all(browsers.map((browser) => browser.auth.twoFactor.verifyTotp({ code: '000000' })));
  const late = new Promise<'waiting'>((resolve) => setTimeout(() => resolve('waiting'), 10_000).unref());
  const done = await Promise.race([answers, late]);
  if (done === 'waiting') {
    await db.owner`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE state = 'idle in transaction'`;
  }
  await small.close();
  if (done === 'waiting') assert.fail('the backend waits for its own connections');
  assert.deepEqual(done.map((answer) => answer.error?.code), ['INVALID_CODE', 'INVALID_CODE', 'INVALID_CODE']);
});

test('ub.two_factor() in SQL: true when the request passed a second step', async () => {
  const { id } = await newUser();
  const asUser = (twoFactor?: boolean) =>
    dbFor(db.owner).asUser(id, async (sql) => (await sql`SELECT ub.two_factor() AS ok`)[0]!.ok, { twoFactor });
  assert.deepEqual([await asUser(), await asUser(true)], [false, true]);
});

test('off (the default): its endpoints are not there', async () => {
  const { browser } = await newUser(off);
  assert.equal((await browser.post('/api/auth/two-factor/enable', { password: PASSWORD })).status, 404);
  const config = (await (await browser.fetch('/api/auth/config')).json()) as { twoFactor: boolean };
  assert.equal(config.twoFactor, false);
});
