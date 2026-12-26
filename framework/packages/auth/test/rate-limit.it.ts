/**
 * The limits per address (docs/auth/login-server.md, "Limits per address"): the login server's endpoints, and the backend's
 * own logins and signups, as settings, counted per browser address, the connection's or, behind a proxy, the header it names (backend.client-address-header).
 * And the lock of a password login, counted per email. On a real server and PostgreSQL migrated by Flyway with the
 * demo's db/ folder. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { after, before, test } from 'node:test';

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

import { aMinuteLater, codeFor, emailsTo } from './device.ts';

let db: Database;
let direct: RunningServer;
let proxied: RunningServer;

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as { port: number };
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** A login server with its limits on, and these settings. */
async function loginServer(settings: Record<string, string>): Promise<RunningServer> {
  const port = await freePort();
  return start({
    env: {
      ...db.env(),
      'backend.port': String(port),
      'backend.url': `http://localhost:${port}`,
      'auth.login-server': 'true',
      'auth.rate-limit.enabled': 'true',
      'auth.rate-limit.login': '2',
      'auth.rate-limit.signup': '1',
      'auth.rate-limit.authorize': '2',
      'auth.rate-limit.token': '1',
      'auth.rate-limit.userinfo': '60',
      ...settings,
    },
  });
}

before(async () => {
  db = await startDatabase();
  direct = await loginServer({});
  proxied = await loginServer({
    'backend.client-address-header': 'X-Real-IP',
    'auth.email-login.enabled': 'true',
    'auth.email-login.signup': 'false',
  });
});

after(async () => {
  await direct?.close();
  await proxied?.close();
  await db?.stop();
});

/** An app's login, as a browser opens it (the client needn't exist: the limit comes first). */
const authorize = (server: RunningServer, headers: Record<string, string> = {}) =>
  fetch(`http://localhost:${server.port}/api/auth/oauth2/authorize?client_id=nobody&response_type=code`, {
    headers,
    redirect: 'manual',
  }).then((response) => response.status);

test("each endpoint's limit is a setting: auth.rate-limit.authorize, auth.rate-limit.token", async () => {
  assert.notEqual(await authorize(direct), 429);
  assert.notEqual(await authorize(direct), 429);
  assert.equal(await authorize(direct), 429);

  const token = () =>
    fetch(`http://localhost:${direct.port}/api/auth/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=authorization_code&code=nothing&client_id=nobody',
    }).then((response) => response.status);
  assert.notEqual(await token(), 429);
  assert.equal(await token(), 429);
});

test('behind a proxy without backend.client-address-header: said once in the log, with what to write', async (t) => {
  const lines: string[] = [];
  t.mock.method(console, 'log', (line: string) => void lines.push(line));
  const server = await loginServer({});
  const known = await loginServer({ 'backend.client-address-header': 'X-Real-IP' });
  const said = () => lines.filter((line) => line.includes('backend.client-address-header'));
  try {
    await authorize(server);
    await authorize(known, { 'X-Forwarded-For': '203.0.113.7', 'X-Real-IP': '203.0.113.7' });
    assert.deepEqual(said(), []);
    for (const address of ['203.0.113.7', '203.0.113.8']) await authorize(server, { 'CF-Connecting-IP': address });
    assert.equal(said().length, 1, lines.join('\n'));
    assert.match(said()[0]!, /warning: .*proxy.*cf-connecting-ip.*limits.*docs\/auth\/login-server\.md#limits-per-address/);
  } finally {
    await server.close();
    await known.close();
  }
});

test("without backend.client-address-header: the connection's address, whatever the browser sends", async () => {
  // Over the limit (the test above): a made-up X-Forwarded-For doesn't open a new count.
  assert.equal(await authorize(direct, { 'X-Forwarded-For': '203.0.113.7' }), 429);
  assert.equal(await authorize(direct, { 'X-Unobase-Client-Address': '203.0.113.8' }), 429);
});

test('behind a proxy: counted per the address in the header it names, each browser its own count', async () => {
  const from = (address: string) => authorize(proxied, { 'X-Real-IP': address });
  assert.notEqual(await from('198.51.100.1'), 429);
  assert.notEqual(await from('198.51.100.1'), 429);
  assert.equal(await from('198.51.100.1'), 429);
  // Another browser behind the same proxy (the same connection's address): its own count.
  assert.notEqual(await from('198.51.100.2'), 429);
});

test("a request without the proxy's header: counted per the connection's address, not with every other", async () => {
  // The backend reached without its proxy, or a proxy that doesn't set it: each connection's address its own count.
  const fromLocal = (localAddress: string, headers: Record<string, string> = {}) =>
    new Promise<number>((resolve, reject) => {
      const request = httpRequest(
        {
          host: '127.0.0.1',
          port: proxied.port,
          path: '/api/auth/oauth2/authorize?client_id=nobody&response_type=code',
          localAddress,
          headers,
        },
        (response) => {
          response.resume();
          resolve(response.statusCode!);
        },
      );
      request.on('error', reject);
      request.end();
    });
  assert.notEqual(await fromLocal('127.0.0.1'), 429);
  assert.notEqual(await fromLocal('127.0.0.1', { 'X-Real-IP': '' }), 429);
  assert.equal(await fromLocal('127.0.0.1'), 429);
  // Another address, without the header either: its own count, not the one above.
  assert.notEqual(await fromLocal('127.0.0.2'), 429);
});

const post = (server: RunningServer, path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`http://localhost:${server.port}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${server.port}`, ...headers },
    body: JSON.stringify(body),
  });

test("the backend's own logins: auth.rate-limit.login a minute per address, whatever the email, the right password too", async () => {
  const from = { 'X-Real-IP': '198.51.100.20' };
  const email = `limit-${Date.now()}@example.com`;
  // Made from another address (signups count apart).
  assert.equal((await post(proxied, '/api/auth/sign-up/email', { email, password: 'correct-horse-battery', name: '' }, { 'X-Real-IP': '198.51.100.21' })).status, 200);

  assert.equal((await post(proxied, '/api/auth/sign-in/email', { email, password: 'wrong-password-1' }, from)).status, 401);
  assert.equal((await post(proxied, '/api/auth/sign-in/email', { email: 'other@example.com', password: 'wrong-password-2' }, from)).status, 401);
  const refused = await post(proxied, '/api/auth/sign-in/email', { email, password: 'correct-horse-battery' }, from);
  assert.equal(refused.status, 429);
  // Another browser: its own count, so it logs in.
  assert.equal((await post(proxied, '/api/auth/sign-in/email', { email, password: 'correct-horse-battery' }, { 'X-Real-IP': '198.51.100.22' })).status, 200);
});

test('accounts made and emails asked: auth.rate-limit.signup a minute per address, each route its own count', async () => {
  const from = { 'X-Real-IP': '198.51.100.30' };
  const email = () => `signup-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`;
  assert.equal((await post(proxied, '/api/auth/sign-up/email', { email: email(), password: 'correct-horse-battery', name: '' }, from)).status, 200);
  assert.equal((await post(proxied, '/api/auth/sign-up/email', { email: email(), password: 'correct-horse-battery', name: '' }, from)).status, 429);
  assert.equal((await post(proxied, '/api/auth/request-password-reset', { email: email() }, from)).status, 200);
  assert.equal((await post(proxied, '/api/auth/request-password-reset', { email: email() }, from)).status, 429);
});

// The lock of a password login (docs/auth/authentication.md, "Endpoints and sessions"), counted per email.

let addresses = 0;
/** From a browser address of its own each time: the limits per address never answer. */
const elsewhere = () => ({ 'X-Real-IP': `198.18.${++addresses >> 8}.${addresses & 255}` });
const PASSWORD = 'correct-horse-battery';
const LOCKED = { code: 'ACCOUNT_TEMPORARILY_LOCKED', message: 'Too many wrong passwords. Try again in 15 minutes, or reset your password.' };

const logIn = (email: string, password = PASSWORD, server = proxied) => post(server, '/api/auth/sign-in/email', { email, password }, elsewhere());
const logInStatus = async (email: string, password?: string, server?: RunningServer) => (await logIn(email, password, server)).status;

async function signUp(server = proxied): Promise<string> {
  const email = `lock-${randomUUID()}@example.com`;
  assert.equal((await post(server, '/api/auth/sign-up/email', { email, password: PASSWORD, name: '' }, elsewhere())).status, 200);
  return email;
}

async function wrongPasswords(times: number, email: string, server = proxied): Promise<void> {
  for (let i = 1; i <= times; i++) assert.equal(await logInStatus(email, `wrong-password-${i}`, server), 401, `wrong password ${i}`);
}

/** Every count made so far, as if it were this much older. */
const minutesPass = (minutes: number) => db.owner`UPDATE ub.rate_limits SET last_request = last_request - ${minutes * 60_000}`;

test('10 wrong passwords in a row, from any address, lock the password login of that email for 15 minutes', async () => {
  const email = await signUp();
  const other = await signUp();
  await wrongPasswords(10, email);
  const refused = await logIn(email);
  assert.deepEqual([refused.status, await refused.json()], [429, LOCKED]);
  assert.equal(await logInStatus(email.toUpperCase()), 429);
  assert.equal(await logInStatus(other), 200);

  // Tries while it is locked don't make it longer.
  await minutesPass(14);
  assert.equal(await logInStatus(email), 429);
  await minutesPass(1);
  await wrongPasswords(9, email);
  assert.equal(await logInStatus(email), 200);
});

test('a right password starts the count again; one that is refused unread does not', async () => {
  const email = await signUp();
  await wrongPasswords(9, email);
  assert.equal(await logInStatus(email), 200);
  await wrongPasswords(9, email);
  assert.equal(await logInStatus(email, 'x'.repeat(129)), 400);
  assert.equal(await logInStatus(email), 429);
});

test("an email without an account is locked the same: the answers don't tell", async () => {
  const nobody = `nobody-${randomUUID()}@example.com`;
  await wrongPasswords(10, nobody);
  const refused = await logIn(nobody);
  assert.deepEqual([refused.status, await refused.json()], [429, LOCKED]);
  // However long: refused as before.
  assert.equal(await logInStatus(`${'x'.repeat(5000)}@example.com`), 401);
});

test('many at once: 10 passwords are tried, no more', async () => {
  const email = await signUp();
  const answers = await Promise.all(Array.from({ length: 30 }, (_, i) => logInStatus(email, `wrong-password-${i}`)));
  assert.equal(answers.filter((status) => status === 401).length, 10);
  assert.equal(answers.filter((status) => status === 429).length, 20);
});

test('only the password is locked: who is logged in stays so, a code by email works, a new password unlocks', async () => {
  const email = await signUp();
  const { token } = (await (await logIn(email)).json()) as { token: string };
  await wrongPasswords(10, email);
  assert.equal(await logInStatus(email), 429);

  const session = await fetch(`http://localhost:${proxied.port}/api/auth/get-session`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(((await session.json()) as { user: { email: string } }).user.email, email);

  assert.equal((await post(proxied, '/api/auth/email-otp/send-verification-otp', { email, type: 'sign-in' }, elsewhere())).status, 200);
  const otp = await codeFor(db, email);
  assert.equal((await post(proxied, '/api/auth/sign-in/email-otp', { email, otp }, elsewhere())).status, 200);
  assert.equal(await logInStatus(email), 429);

  assert.equal((await post(proxied, '/api/auth/request-password-reset', { email }, elsewhere())).status, 200);
  const link = new URL(/http\S+/.exec((await emailsTo(db, email)).at(-1)!.text)![0]);
  const newPassword = 'another-horse-battery';
  const resetToken = link.pathname.split('/').at(-1);
  assert.equal((await post(proxied, '/api/auth/reset-password', { newPassword, token: resetToken }, elsewhere())).status, 200);
  assert.equal(await logInStatus(email, newPassword), 200);
});

test("Better Auth's own cleaning of ub.rate_limits leaves a lock its 15 minutes, then deletes it", async () => {
  const email = await signUp();
  await wrongPasswords(10, email);
  const { count: before } = (await db.owner`SELECT count(*)::int AS count FROM ub.rate_limits`)[0] as { count: number };
  const from = elsewhere();
  /** It cleans when an address comes back after its minute. */
  const cleaned = () => post(proxied, '/api/auth/sign-in/email', { email: 'cleaning@example.com', password: PASSWORD }, from);
  await cleaned();
  await minutesPass(14);
  await cleaned();
  assert.equal(await logInStatus(email), 429);
  await minutesPass(2);
  await cleaned();
  const { count: left } = (await db.owner`SELECT count(*)::int AS count FROM ub.rate_limits`)[0] as { count: number };
  assert.ok(left < before, `${left} rows left of ${before}`);
  assert.equal(await logInStatus(email), 200);
});

test('the right password of an address not confirmed yet is no wrong password', async () => {
  const strict = await loginServer({ 'backend.client-address-header': 'X-Real-IP', 'auth.require-verified-email': 'true' });
  try {
    const email = await signUp(strict);
    for (let i = 0; i < 12; i++) assert.equal(await logInStatus(email, PASSWORD, strict), 403);
  } finally {
    await strict.close();
  }
});

// The emails anyone can ask for (docs/auth/authentication.md, "Email verification and password reset"), counted per address they go to.

const sentTo = async (email: string, subject: string) => (await emailsTo(db, email)).filter((sent) => sent.subject === subject).length;
const askReset = async (email: string, server = proxied) => {
  assert.equal((await post(server, '/api/auth/request-password-reset', { email }, elsewhere())).status, 200);
  await aMinuteLater(db);
};

test('5 emails of a kind an hour to an address, from any browser: then the same answer, and no email', async () => {
  const email = await signUp();
  for (let i = 0; i < 7; i++) await askReset(email);
  assert.equal(await sentTo(email, 'Reset your password'), 5);
  // Another kind, another address: their own count.
  const code = () => post(proxied, '/api/auth/email-otp/send-verification-otp', { email, type: 'sign-in' }, elsewhere());
  assert.equal((await code()).status, 200);
  assert.equal(await sentTo(email, 'Your login code'), 1);
  const other = await signUp();
  await askReset(other);
  assert.equal(await sentTo(other, 'Reset your password'), 1);

  await db.owner`UPDATE ub.verifications SET expires_at = expires_at - interval '1 hour' WHERE identifier LIKE 'sent:%'`;
  await askReset(email);
  assert.equal(await sentTo(email, 'Reset your password'), 6);
});

test('login codes: the 5th works after more are asked for, and logging in starts the count again', async () => {
  const email = await signUp();
  const ask = async () => {
    assert.equal((await post(proxied, '/api/auth/email-otp/send-verification-otp', { email, type: 'sign-in' }, elsewhere())).status, 200);
    await aMinuteLater(db);
  };
  for (let i = 0; i < 7; i++) await ask();
  assert.equal(await sentTo(email, 'Your login code'), 5);
  assert.equal((await post(proxied, '/api/auth/sign-in/email-otp', { email, otp: await codeFor(db, email) }, elsewhere())).status, 200);
  await ask();
  assert.equal(await sentTo(email, 'Your login code'), 6);
});

test('auth.rate-limit.enabled false: no lock, and no limit an hour on emails', async () => {
  const unlimited = await loginServer({ 'auth.rate-limit.enabled': 'false' });
  try {
    const email = await signUp(unlimited);
    await wrongPasswords(12, email, unlimited);
    assert.equal(await logInStatus(email, PASSWORD, unlimited), 200);
    for (let i = 0; i < 7; i++) await askReset(email, unlimited);
    assert.equal(await sentTo(email, 'Reset your password'), 7);
  } finally {
    await unlimited.close();
  }
});
