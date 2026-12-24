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
    env: { ...env, 'backend.port': String(port), 'backend.url': base, 'frontend.url': base, 'auth.cookie-secure': 'false' },
  });
  https = await start({ env: { ...env, 'backend.url': PUBLIC, 'frontend.url': PUBLIC } });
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
    assert.equal(await browser.loginWith(provider, user, 'redirect=/projects'), `${PUBLIC}/projects`);
    const me = await browser.get('/auth/me');
    assert.equal(me.status, 200);
    assert.equal((await me.json()).email, user.email);
  });

  test('every cookie it sets is Secure', async () => {
    const started = await deployed().get('/auth/providers/oidc/login?redirect=/');
    const cookies = started.headers.getSetCookie();
    assert.ok(cookies.length > 0);
    for (const cookie of cookies) assert.match(cookie, /;\s*Secure/i, cookie);
  });

  test('token mode: comes back with a code', async () => {
    const back = await deployed().loginWith(provider, person(), 'redirect=/&mode=token');
    // Better Auth sends it on to our /finish, on the public address.
    assert.equal(new URL(back).pathname, '/auth/providers/finish');
  });

  test('token mode: /finish finds the session', async () => {
    const browser = deployed();
    const back = await browser.loginWith(provider, person(), 'redirect=/&mode=token');
    const finished = await browser.request('GET', back);
    assert.ok(new URL(finished.headers.get('location')!).searchParams.get('login_code'));
    assert.equal((await browser.get('/auth/me')).status, 401);
  });

  test('logging out clears the cookie', async () => {
    const browser = deployed();
    await browser.loginWith(provider, person());
    await browser.post('/auth/logout');
    assert.deepEqual([...browser.cookies.keys()].filter((name) => name.includes('unobase_session')), []);
  });
});

describe('two-factor after a social login, in the browser', () => {
  test('a user without a password sets it up, stays logged in, and passes it at the next login', async () => {
    const browser = new Browser(base);
    const user = person();
    await browser.loginWith(provider, user);
    const { id } = await (await browser.get('/auth/me')).json();
    await db.owner`SELECT ub.grant_role(${id}, 'admin')`;
    assert.equal((await browser.post('/rpc/admin_overview')).status, 403);

    const setup = await browser.post('/auth/two-factor/setup');
    assert.equal(setup.status, 200, await setup.clone().text());
    const { secret } = await setup.json();
    const enabled = await browser.post('/auth/two-factor/enable', { code: totp(secret) });
    assert.equal(enabled.status, 200, await enabled.clone().text());
    assert.equal((await browser.post('/rpc/admin_overview')).status, 200);

    await db.owner`DELETE FROM ub.verifications WHERE identifier LIKE 'totp-used:%'`;
    const again = new Browser(base);
    await again.loginWith(provider, user);
    assert.equal((await (await again.post('/rpc/admin_overview')).json()).error, 'two_factor_required');
    assert.equal((await again.post('/auth/two-factor/verify', { code: totp(secret) })).status, 200);
    assert.equal((await again.post('/rpc/admin_overview')).status, 200);
  });
});

describe('the cookie', () => {
  test('is renewed with the session: an active user stays logged in', async () => {
    const browser = new Browser(base);
    const email = `user-${randomUUID()}@example.com`;
    const signup = await browser.post('/auth/signup', { email, password: PASSWORD });
    const { token } = await signup.json();
    assert.deepEqual((await browser.get('/auth/me')).headers.getSetCookie(), [], 'a new session: nothing to renew');

    // Two days later.
    await db.owner`
      UPDATE ub.sessions SET expires_at = expires_at - interval '2 days', updated_at = updated_at - interval '2 days'
      WHERE token = ${token}`;
    const [cookie] = (await browser.get('/auth/me')).headers.getSetCookie();
    assert.match(cookie ?? '', /^unobase_session=/);
    assert.match(cookie!, /Max-Age=2592000/);
    assert.match(cookie!, /HttpOnly/i);
    assert.deepEqual((await browser.get('/auth/me')).headers.getSetCookie(), [], 'once a day');
  });

  test('is not set for a client that sends a Bearer token', async () => {
    const email = `user-${randomUUID()}@example.com`;
    const { token } = await (await new Browser(base).post('/auth/signup', { email, password: PASSWORD })).json();
    await db.owner`UPDATE ub.sessions SET expires_at = expires_at - interval '2 days' WHERE token = ${token}`;
    const me = await new Browser(base).request('GET', '/auth/me', undefined, { Authorization: `Bearer ${token}` });
    assert.equal(me.status, 200);
    assert.deepEqual(me.headers.getSetCookie(), []);
  });
});

describe('another site', () => {
  test("can't log a visitor in, sign them up or act for them", async () => {
    const email = `user-${randomUUID()}@example.com`;
    const browser = new Browser(base);
    await browser.post('/auth/signup', { email, password: PASSWORD });
    // A form of another site: the browser sends its text as it is.
    const form = { 'Content-Type': 'text/plain', Origin: 'https://evil.example' };
    const credentials = JSON.stringify({ email, password: PASSWORD });
    for (const path of ['/auth/login', '/auth/signup', '/auth/logout']) {
      const answer = await browser.request('POST', path, credentials, form);
      assert.equal(answer.status, 403, path);
      assert.equal((await answer.json()).error, 'forbidden');
      assert.deepEqual(answer.headers.getSetCookie(), []);
    }
    assert.equal((await browser.get('/auth/me')).status, 200);
  });

  test("the app's own pages, and clients that aren't browsers, can", async () => {
    const email = `user-${randomUUID()}@example.com`;
    assert.equal((await new Browser(base).post('/auth/signup', { email, password: PASSWORD }, { Origin: base })).status, 201);
    assert.equal((await new Browser(base).post('/auth/login', { email, password: PASSWORD })).status, 200);
  });
});

test("a database that doesn't answer is an error, not a logout", async () => {
  const email = `user-${randomUUID()}@example.com`;
  const { token } = await (await new Browser(base).post('/auth/signup', { email, password: PASSWORD })).json();
  const me = () => new Browser(base).request('GET', '/auth/me', undefined, { Authorization: `Bearer ${token}` });
  await db.owner`ALTER TABLE ub.sessions RENAME TO sessions_away`;
  try {
    assert.equal((await me()).status, 500);
  } finally {
    await db.owner`ALTER TABLE ub.sessions_away RENAME TO sessions`;
  }
  assert.equal((await me()).status, 200);
});
