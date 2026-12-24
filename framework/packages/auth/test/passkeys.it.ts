/**
 * What Unobase adds to Better Auth's passkeys (docs/auth/passwordless.md): a confirmed address first, an email to the user, the
 * last use, and the second step they pass. On a real server and PostgreSQL migrated by Flyway with the demo's db/ folder,
 * with a software authenticator (soft-authenticator.ts). Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

import { Device, emailsTo, enableTwoFactor } from './device.ts';
import { type Bend, SoftAuthenticator } from './soft-authenticator.ts';

const PASSWORD = 'correct-horse-battery';
const APP = 'http://localhost:10100';

let db: Database;
let server: RunningServer;

before(async () => {
  db = await startDatabase();
  server = await start({
    env: {
      ...db.env(),
      'auth.passkeys.enabled': 'true',
      'auth.passkeys.rp-id': 'localhost',
      'auth.passkeys.rp-name': 'localhost',
      'auth.two-factor.enabled': 'true',
      'auth.two-factor.issuer': 'localhost',
    },
  });
});

after(async () => {
  await server?.close();
  await db?.stop();
});

type Answer = Omit<Response, 'json'> & { json(): Promise<any> };
const device = () => new Device(`http://localhost:${server.port}`, APP);

async function newUser(emailVerified = true): Promise<{ id: string; email: string; browser: Device }> {
  const browser = device();
  const email = `user-${randomUUID()}@example.com`;
  const { data } = await browser.auth.signUp.email({ email, password: PASSWORD, name: 'Ada' });
  await db.owner`UPDATE ub.users SET email_verified = ${emailVerified} WHERE id = ${data!.user.id}`;
  return { id: data!.user.id, email, browser };
}

async function add(browser: Device, authenticator: SoftAuthenticator, name?: string): Promise<Answer> {
  const options = await browser.fetch('/auth/passkey/generate-register-options');
  if (options.status !== 200) return options;
  const response = authenticator.create((await options.json()) as Parameters<SoftAuthenticator['create']>[0]);
  return browser.post('/auth/passkey/verify-registration', { response, name });
}

async function login(browser: Device, authenticator: SoftAuthenticator, bend: Bend = {}): Promise<Answer> {
  const options = await (await browser.fetch('/auth/passkey/generate-authenticate-options')).json();
  const response = authenticator.get(options as Parameters<SoftAuthenticator['get']>[0], bend);
  return browser.post('/auth/passkey/verify-authentication', { response });
}

test('add one: an email says so; log in with it: a second step passed, and its last use kept', async () => {
  const { id, email, browser } = await newUser();
  const authenticator = new SoftAuthenticator(APP);
  const added = await add(browser, authenticator, 'My laptop');
  assert.equal(added.status, 200, await added.clone().text());
  const sent = (await emailsTo(db, email)).at(-1)!;
  assert.equal(sent.subject, 'A passkey was added to your account');
  assert.match(sent.text, /"My laptop"/);
  await enableTwoFactor(db, browser, PASSWORD);

  const phone = device();
  const loggedIn = await login(phone, authenticator);
  assert.equal(loggedIn.status, 200, await loggedIn.clone().text());
  const { data } = await phone.auth.getSession();
  assert.equal(data?.user.id, id);
  assert.equal((data?.session as { twoFactor?: boolean }).twoFactor, true);
  const [row] = await db.owner`SELECT last_used_at FROM ub.passkeys WHERE user_id = ${id}`;
  assert.notEqual(row!['last_used_at'], null);
});

test('adding one needs a confirmed address, and a login less than a day old', async () => {
  const unverified = await add((await newUser(false)).browser, new SoftAuthenticator(APP));
  assert.deepEqual([unverified.status, (await unverified.json()).code], [403, 'EMAIL_NOT_VERIFIED']);
  const { id, browser } = await newUser();
  await db.owner`UPDATE ub.sessions SET created_at = now() - interval '2 days' WHERE user_id = ${id}`;
  assert.equal((await add(browser, new SoftAuthenticator(APP))).status, 403);
});

test('refused: made on another site, or without Face ID, a fingerprint or the PIN', async () => {
  const { browser } = await newUser();
  const authenticator = new SoftAuthenticator(APP);
  await add(browser, authenticator);
  for (const bend of [{ origin: 'https://evil.example' }, { userVerified: false }]) {
    const visitor = device();
    assert.notEqual((await login(visitor, authenticator, bend)).status, 200, JSON.stringify(bend));
    assert.equal((await visitor.auth.getSession()).data, null);
  }
});
