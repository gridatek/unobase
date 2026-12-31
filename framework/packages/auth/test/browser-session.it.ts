/**
 * The session in a browser (docs/auth/authentication.md, "Endpoints and sessions"): the cookie of a social login, over HTTP
 * and HTTPS, its renewal, requests of other sites, and a database that doesn't answer. On a real server, PostgreSQL
 * migrated by Flyway and a fake OpenID Connect provider. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { after, before, describe, test } from 'node:test';

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

import { Browser } from './browser.ts';
import { FakeOidcProvider, type FakeUser } from './fake-oidc.ts';
import { Device, enableTwoFactor } from './device.ts';
import { totp } from './totp.ts';

const PASSWORD = 'correct-horse-battery';
const PUBLIC = 'https://app.example.com';

let db: Database;
let provider: FakeOidcProvider;
/** On its own address, over HTTP. */
let server: RunningServer;
let base: string;
/** Behind a proxy with HTTPS, as deployed. */
let https: RunningServer;

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as { port: number };
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

before(async () => {
  db = await startDatabase();
  provider = new FakeOidcProvider();
  await provider.start();
  const port = await freePort();
  base = `http://localhost:${port}`;
  const env = {
    ...db.env(),
    'auth.two-factor.enabled': 'true',
    'auth.two-factor.issuer': 'localhost',
    'auth.two-factor.required-roles': 'admin',
    'auth.providers.oidc.issuer': provider.issuer,
    'auth.providers.oidc.client-id': provider.clientId,
    'auth.providers.oidc.client-secret': provider.clientSecret,
    'auth.providers.oidc.name': 'Test SSO',
  };
  server = await start({
    env: { ...env, 'apps.api.port': String(port), 'apps.api.url': base, 'apps.web.url': base, 'auth.cookie-secure': 'false' },
  });
  https = await start({ env: { ...env, 'apps.api.url': PUBLIC, 'apps.web.url': PUBLIC } });
});

after(async () => {
  await server?.close();
  await https?.close();
  await provider?.stop();
  await db?.stop();
});

const person = (): FakeUser => ({
  sub: randomUUID(),
  email: `user-${randomUUID()}@example.com`,
  email_verified: true,
  name: 'Ada Lovelace',
});
const deployed = () => new Browser(`http://localhost:${https.port}`, PUBLIC);

describe('a social login over HTTPS', () => {
  test('logs the browser in', async () => {
    const browser = deployed();
    const user = person();
    assert.equal(await browser.loginWith(provider, user, '/projects'), `${PUBLIC}/projects`);
    assert.equal((await browser.user())?.email, user.email);
  });

  test('every cookie it sets is Secure', async () => {
    const started = await deployed().get('/api/auth/providers/oidc/login?redirect=/&state=app-state');
    const cookies = started.headers.getSetCookie();
    assert.ok(cookies.length > 0);
    for (const cookie of cookies) assert.match(cookie, /;\s*Secure/i, cookie);
  });

  test('without cookies (a mobile app): a code in the URL, no session left in the browser', async (t) => {
    const browser = deployed();
    const { internalAdapter } = await https.auth!.betterAuth.$context;
    const lookups = t.mock.method(internalAdapter, 'findSession');
    const back = new URL(await browser.openLogin(provider, person()));
    assert.equal(back.origin, PUBLIC);
    assert.ok(back.searchParams.get('login_code'));
    assert.equal(lookups.mock.callCount(), 1);
    assert.equal(await browser.user(), null);
  });

  test('a mobile login code needs an active session of a user who can log in', async () => {
    const browser = new Browser(base);
    const { id, token } = await browser.signUp(`user-${randomUUID()}@example.com`, PASSWORD);
    await db.owner`UPDATE ub.users SET banned = true WHERE id = ${id}`;
    assert.equal(await server.auth!.oneTimeCode(token), null);
    await db.owner`DELETE FROM ub.sessions WHERE user_id = ${id}`;
    assert.equal(await server.auth!.oneTimeCode(token), null);
  });

  test('logging out clears the cookie', async () => {
    const browser = deployed();
    await browser.loginWith(provider, person());
    await browser.post('/api/auth/sign-out');
    assert.deepEqual([...browser.cookies.keys()].filter((name) => name.includes('unobase_session')), []);
  });
});

describe('two-factor after a social login, in the browser', () => {
  test('a user without a password sets it up, stays logged in, and passes it at the next login', async () => {
    const browser = new Browser(base);
    const user = person();
    await browser.loginWith(provider, user);
    const { id } = (await browser.user())!;
    await db.owner`SELECT ub.grant_role(${id}, 'admin')`;
    assert.equal((await browser.post('/api/rpc/admin_overview')).status, 403);

    const page = new Device(base, base);
    for (const [name, value] of browser.cookies) page.cookies.set(name, value);
    const { secret } = await enableTwoFactor(db, page);
    assert.equal((await page.post('/api/rpc/admin_overview')).status, 200);

    const again = new Browser(base);
    await again.loginWith(provider, user);
    assert.equal((await (await again.post('/api/rpc/admin_overview')).json()).error, 'two_factor_required');
    assert.equal((await again.post('/api/auth/two-factor/verify-totp', { code: totp(secret) })).status, 200);
    assert.equal((await again.post('/api/rpc/admin_overview')).status, 200);
  });
});

describe('the cookie', () => {
  test('is renewed with the session: an active user stays logged in', async () => {
    const browser = new Browser(base);
    const email = `user-${randomUUID()}@example.com`;
    const { token } = await browser.signUp(email, PASSWORD);
    assert.deepEqual((await browser.post('/api/rpc/hello')).headers.getSetCookie(), [], 'a new session: nothing to renew');

    // Two days later.
    await db.owner`
      UPDATE ub.sessions SET expires_at = expires_at - interval '2 days', updated_at = updated_at - interval '2 days'
      WHERE token = ${token.split('.')[0]!}`;
    const [cookie] = (await browser.post('/api/rpc/hello')).headers.getSetCookie();
    assert.match(cookie ?? '', /^unobase_session=/);
    assert.match(cookie!, /Max-Age=2592000/);
    assert.match(cookie!, /HttpOnly/i);
    assert.deepEqual((await browser.post('/api/rpc/hello')).headers.getSetCookie(), [], 'once a day');
    // Still one Better Auth reads.
    assert.equal((await browser.user())?.email, email);
  });

  test("rememberMe: false: gone with the browser, and after a day, whatever it calls", async () => {
    const email = `user-${randomUUID()}@example.com`;
    await new Browser(base).signUp(email, PASSWORD);
    const browser = new Browser(base);
    const login = await browser.post('/api/auth/sign-in/email', { email, password: PASSWORD, rememberMe: false });
    const cookie = login.headers.getSetCookie().find((c) => c.startsWith('unobase_session='))!;
    assert.doesNotMatch(cookie, /Max-Age|Expires/i);

    for (const [method, path] of [
      ['POST', '/api/rpc/hello'],
      ['GET', '/api/storage/files'],
      ['GET', '/api/auth/config'],
      ['GET', '/api/auth/get-session'],
      ['GET', '/api/auth/list-sessions'],
    ] as const) {
      const answer = await browser.request(method, path);
      assert.equal(answer.status, 200, path);
      assert.deepEqual(answer.headers.getSetCookie(), [], path);
    }
    const token = browser.cookies.get('unobase_session')!.split('.')[0]!;
    const [session] = await db.owner`SELECT expires_at <= now() + interval '1 day' AS "aDay" FROM ub.sessions WHERE token = ${token}`;
    assert.equal(session!['aDay'], true);
  });

  test('is not set for a client that sends a Bearer token', async () => {
    const email = `user-${randomUUID()}@example.com`;
    const { token } = await new Browser(base).signUp(email, PASSWORD);
    await db.owner`UPDATE ub.sessions SET expires_at = expires_at - interval '2 days' WHERE token = ${token.split('.')[0]!}`;
    const me = await new Browser(base).request('POST', '/api/rpc/list_my_projects', {}, { Authorization: `Bearer ${token}` });
    assert.equal(me.status, 200);
    assert.deepEqual(me.headers.getSetCookie(), []);
  });
});

describe('another site', () => {
  test("can't log a visitor in, sign them up or act for them", async () => {
    const email = `user-${randomUUID()}@example.com`;
    const browser = new Browser(base);
    await browser.signUp(email, PASSWORD);
    // A form of another site: the browser sends its text as it is.
    const form = { 'Content-Type': 'text/plain', Origin: 'https://evil.example' };
    const credentials = JSON.stringify({ email, password: PASSWORD });
    for (const path of ['/api/auth/sign-in/email', '/api/auth/sign-up/email', '/api/auth/one-time-token/verify', '/api/auth/sign-out']) {
      const answer = await browser.request('POST', path, credentials, form);
      assert.ok(answer.status === 403 || answer.status === 415, `${path}: ${answer.status}`);
      assert.deepEqual(answer.headers.getSetCookie(), []);
    }
    assert.equal((await browser.user())?.email, email);
  });

  test("the app's own pages, and clients that aren't browsers, can", async () => {
    const email = `user-${randomUUID()}@example.com`;
    await new Browser(base).signUp(email, PASSWORD);
    // A script of Node: no Origin, no cookie.
    const { status } = await fetch(`${base}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    assert.equal(status, 200);
  });
});

test("a database that doesn't answer is an error, not a logout", async () => {
  const email = `user-${randomUUID()}@example.com`;
  const { token } = await new Browser(base).signUp(email, PASSWORD);
  const me = () => new Browser(base).request('POST', '/api/rpc/list_my_projects', {}, { Authorization: `Bearer ${token}` });
  await db.owner`ALTER TABLE ub.sessions RENAME TO sessions_away`;
  try {
    assert.equal((await me()).status, 500);
    // Better Auth's endpoints too.
    for (const path of ['/api/auth/get-session', '/api/auth/list-sessions']) {
      const answer = await new Browser(base).request('GET', path, undefined, { Authorization: `Bearer ${token}` });
      assert.equal(answer.status, 500, path);
    }
  } finally {
    await db.owner`ALTER TABLE ub.sessions_away RENAME TO sessions`;
  }
  assert.equal((await me()).status, 200);
});
