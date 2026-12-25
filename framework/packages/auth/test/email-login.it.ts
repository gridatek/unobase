/**
 * Logging in with a code by email (docs/auth/passwordless.md): what Unobase adds to Better Auth's `email-otp` plugin. On a real
 * server and PostgreSQL migrated by Flyway with the demo's db/ folder. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

import { codeFor, Device, emailsTo } from './device.ts';

const PASSWORD = 'correct-horse-battery';
const APP = 'http://localhost:10100';

let db: Database;
let server: RunningServer;
/** auth.email-login.signup=false */
let noSignup: RunningServer;
/** Email login off (the default). */
let off: RunningServer;

before(async () => {
  db = await startDatabase();
  const on = { ...db.env(), 'auth.email-login.enabled': 'true' };
  server = await start({ env: { ...on, 'auth.email-login.signup': 'true' } });
  noSignup = await start({ env: { ...on, 'auth.email-login.signup': 'false' } });
  off = await start({ env: db.env() });
});

after(async () => {
  await server?.close();
  await noSignup?.close();
  await off?.close();
  await db?.stop();
});

const device = (target = server) => new Device(`http://localhost:${target.port}`, APP);
const uniqueEmail = () => `user-${randomUUID()}@example.com`;
const ask = ({ auth }: Device, email: string) => auth.emailOtp.sendVerificationOtp({ email, type: 'sign-in' });

test("the email's link opens the frontend's page with the code, in the project's words (ub.auth_email)", async () => {
  const email = uniqueEmail();
  await ask(device(), email);
  const link = new URL(/http\S+/.exec((await emailsTo(db, email))[0]!.text)![0]);
  assert.equal(link.origin + link.pathname, `${APP}/email-login`);
  assert.deepEqual(Object.fromEntries(link.searchParams), { email, code: await codeFor(db, email) });

  await db.owner.unsafe(`
    CREATE FUNCTION ub.auth_email(kind text, link text, details jsonb)
    RETURNS TABLE (subject text, body text, html text)
    LANGUAGE sql
    AS $$ SELECT 'Demo code ' || (details ->> 'code'), 'For ' || (details ->> 'to'), NULL WHERE kind = 'email_login' $$`);
  try {
    const other = uniqueEmail();
    await ask(device(), other);
    const [sent] = await emailsTo(db, other);
    assert.match(sent!.subject, /^Demo code \d{6}$/);
    assert.equal(sent!.text, `For ${other}`);
  } finally {
    await db.owner.unsafe('DROP FUNCTION ub.auth_email(text, text, jsonb)');
  }
});

test("an account that never confirmed its address loses its password and sessions: they weren't proven", async () => {
  const email = uniqueEmail();
  const squatter = device();
  await squatter.auth.signUp.email({ email, password: PASSWORD, name: 'Eve' });
  const owner = device();
  await ask(owner, email);
  assert.equal((await owner.auth.signIn.emailOtp({ email, otp: await codeFor(db, email) })).error, null);
  assert.equal((await owner.auth.getSession()).data?.user.emailVerified, true);
  assert.equal((await squatter.auth.getSession()).data, null);
  assert.equal((await squatter.auth.signIn.email({ email, password: PASSWORD })).error?.status, 401);
});

test('auth.email-login.signup=false: an unknown address gets the same answer, and no email', async () => {
  const [unknown, known] = [uniqueEmail(), uniqueEmail()];
  assert.equal((await ask(device(noSignup), unknown)).error, null);
  assert.deepEqual(await emailsTo(db, unknown), []);
  await device(noSignup).auth.signUp.email({ email: known, password: PASSWORD, name: '' });
  const browser = device(noSignup);
  await ask(browser, known);
  assert.equal((await browser.auth.signIn.emailOtp({ email: known, otp: await codeFor(db, known) })).error, null);
});

test('off (the default): its endpoints are not there', async () => {
  assert.equal((await ask(device(off), uniqueEmail())).error?.status, 404);
});

test('more requests at once than the pool has connections: every email leaves', { timeout: 20_000 }, async () => {
  const small = await start({
    env: { ...db.env(), 'db.pool-size': '2', 'auth.email-login.enabled': 'true', 'auth.email-login.signup': 'true' },
  });
  const emails = Array.from({ length: 6 }, uniqueEmail);
  const answers = Promise.all(emails.map((email) => ask(device(small), email)));
  const late = new Promise<'waiting'>((resolve) => setTimeout(() => resolve('waiting'), 10_000).unref());
  const done = await Promise.race([answers, late]);
  if (done === 'waiting') {
    // Free the connections, or closing would wait too.
    await db.owner`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE state = 'idle in transaction'`;
  }
  await small.close();
  assert.notEqual(done, 'waiting', 'the backend waits for its own connections');
  for (const email of emails) assert.equal((await emailsTo(db, email)).length, 1);
});
