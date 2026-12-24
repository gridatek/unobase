/**
 * What Unobase adds to Better Auth's two-factor (docs/auth/two-factor.md): roles that require it, the session's flag for SQL
 * (ub.two_factor), turning it off for a user, and the logins that pass it by themselves. The rest is in better-auth.it.ts.
 * On a real server and PostgreSQL migrated by Flyway with the demo's db/ folder. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

import { dbFor } from '../../core/src/db.ts';
import { codeFor, Device, emailsTo, enableTwoFactor } from './device.ts';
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

describe('requiring it: auth.two-factor.required-roles', () => {
  test('an admin without it can only set it up; then everything', async () => {
    const { browser } = await newAdmin();
    const blocked = await overview(browser);
    assert.equal(blocked.status, 403);
    assert.equal(((await blocked.json()) as { error: string }).error, 'two_factor_required');
    assert.deepEqual((await browser.auth.getSession()).data?.user.id !== undefined, true);
    assert.equal((await browser.auth.listSessions()).error?.status, 403);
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
