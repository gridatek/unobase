/**
 * Login providers (docs/auth/social-login.md) against a fake OpenID Connect provider (fake-oidc.ts), set up as the generic
 * provider (auth.providers.oidc.*), on a real server and PostgreSQL migrated by Flyway. Needs Docker.
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { after, before, describe, test } from 'node:test';

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

import { FakeOidcProvider, type FakeUser } from './fake-oidc.ts';

const APP = 'http://localhost:10100';
const PASSWORD = 'correct-horse-battery';

let db: Database;
let provider: FakeOidcProvider;
let server: RunningServer;
let base: string;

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
  server = await start({
    env: {
      ...db.env(),
      'backend.port': String(port),
      // The API on its own origin: providers send users back to it.
      'backend.url': base,
      'auth.providers.oidc.issuer': provider.issuer,
      'auth.providers.oidc.client-id': provider.clientId,
      'auth.providers.oidc.client-secret': provider.clientSecret,
      'auth.providers.oidc.name': 'Test SSO',
      // The frontend on another origin (docs/deploy/README.md): Better Auth's answers carry the CORS headers too.
      'cors-origins': APP,
    },
    handleSignals: false,
  });
});

after(async () => {
  await server?.close();
  await provider?.stop();
  await db?.stop();
});

type TestResponse = Omit<Response, 'json'> & { json(): Promise<any> };

/** A browser: keeps the backend's cookies, follows no redirect by itself. */
class Browser {
  readonly cookies = new Map<string, string>();

  async request(
    method: string,
    url: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<TestResponse> {
    const all: Record<string, string> = { ...headers };
    if (url.startsWith(base) && this.cookies.size > 0) {
      all['Cookie'] = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    }
    if (body !== undefined) all['Content-Type'] = 'application/json';
    const response = await fetch(url, {
      method,
      headers: all,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
    });
    if (url.startsWith(base)) {
      for (const cookie of response.headers.getSetCookie()) {
        const [pair] = cookie.split(';');
        const [name, ...value] = pair!.split('=');
        if (/max-age=0/i.test(cookie)) this.cookies.delete(name!);
        else this.cookies.set(name!, value.join('='));
      }
    }
    return response as TestResponse;
  }

  get = (path: string) => this.request('GET', `${base}${path}`);
  post = (path: string, body?: unknown) => this.request('POST', `${base}${path}`, body, { Origin: APP });
}

/**
 * A login started by a link, as the client does it: `GET /auth/providers/oidc/login`, the provider's page, its redirect
 * to the callback. Answers where the backend finally sends the browser.
 */
async function openLogin(browser: Browser, user: FakeUser | null, query: string): Promise<URL> {
  provider.next(user);
  const started = await browser.get(`/auth/providers/oidc/login?${query}`);
  assert.equal(started.status, 302, await started.clone().text());
  const authorized = await browser.request('GET', started.headers.get('location')!);
  const callback = await browser.request('GET', authorized.headers.get('location')!);
  assert.equal(callback.status, 302, await callback.clone().text());
  return new URL(callback.headers.get('location')!, base);
}

/**
 * A login with the provider, as the frontend starts it: `POST /auth/sign-in/social`, the provider's page, its
 * redirect to the callback. Answers where the backend finally sends the browser.
 */
async function loginWith(
  browser: Browser,
  user: FakeUser | null,
  callbackURL = `${APP}/projects`,
  path = '/auth/sign-in/social',
): Promise<URL> {
  provider.next(user);
  const started = await browser.post(path, { provider: 'oidc', callbackURL, errorCallbackURL: `${APP}/login` });
  assert.equal(started.status, 200, await started.clone().text());
  const { url } = await started.json();
  const authorized = await browser.request('GET', url);
  assert.equal(authorized.status, 302);
  const callback = await browser.request('GET', authorized.headers.get('location')!);
  assert.equal(callback.status, 302, await callback.clone().text());
  return new URL(callback.headers.get('location')!, base);
}

const person = (overrides: Partial<FakeUser> = {}): FakeUser => ({
  sub: randomUUID(),
  email: `user-${randomUUID()}@example.com`,
  email_verified: true,
  name: 'Ada Lovelace',
  ...overrides,
});

async function signup(email: string): Promise<{ id: string; token: string }> {
  const response = await new Browser().post('/auth/signup', { email, password: PASSWORD });
  assert.equal(response.status, 201);
  const body = await response.json();
  return { id: body.user.id, token: body.token };
}

const verify = (id: string) => db.owner`UPDATE ub_auth.users SET email_verified = true WHERE id = ${id}`;

describe('login providers', () => {
  test('GET /auth/providers: the buttons to show', async () => {
    const response = await new Browser().get('/auth/providers');
    assert.deepEqual(await response.json(), {
      password: true,
      emailLogin: false,
      passkeys: false,
      twoFactor: false,
      providers: [{ id: 'oidc', name: 'Test SSO' }],
    });
  });

  test('the buttons of every provider that is on, in a fixed order, the OpenID Connect one last, by its name; none', async () => {
    const buttons = async (settings: Record<string, string>) => {
      const other = await start({ env: { ...db.env(), ...settings }, handleSignals: false });
      try {
        const response = await fetch(`http://localhost:${other.port}/auth/providers`);
        return ((await response.json()) as { providers: unknown }).providers;
      } finally {
        await other.close();
      }
    };
    const app = (name: string) => ({
      [`auth.providers.${name}.client-id`]: 'id',
      [`auth.providers.${name}.client-secret`]: 'secret',
    });
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    assert.deepEqual(
      await buttons({
        ...app('oidc'),
        'auth.providers.oidc.issuer': provider.issuer,
        'auth.providers.oidc.name': 'Acme SSO',
        ...app('facebook'),
        ...app('github'),
        'auth.providers.apple.client-id': 'com.example.web',
        'auth.providers.apple.team-id': 'TEAM123',
        'auth.providers.apple.key-id': 'KEY123',
        'auth.providers.apple.private-key': privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
        ...app('microsoft'),
        'auth.providers.microsoft.tenant': 'common',
        ...app('google'),
      }),
      [
        { id: 'google', name: 'Google' },
        { id: 'microsoft', name: 'Microsoft' },
        { id: 'apple', name: 'Apple' },
        { id: 'github', name: 'GitHub' },
        { id: 'facebook', name: 'Facebook' },
        { id: 'oidc', name: 'Acme SSO' },
      ],
    );
    assert.deepEqual(await buttons({}), []);
  });

  test('a new user: created verified, logged in with the session cookie, back on the frontend', async () => {
    const browser = new Browser();
    const someone = person();
    const back = await loginWith(browser, someone);
    assert.equal(back.toString(), `${APP}/projects`);
    assert.ok(browser.cookies.has('unobase_session'));
    const me = await browser.get('/auth/me');
    assert.equal(me.status, 200);
    const user = await me.json();
    assert.deepEqual([user.email, user.emailVerified, user.roles], [someone.email, true, []]);
    const accounts = await db.owner`
      SELECT provider_id, account_id FROM ub_auth.accounts WHERE user_id = ${user.id}`;
    assert.deepEqual(
      accounts.map((a) => [a.provider_id, a.account_id]),
      [['oidc', someone.sub]],
    );

    // Again: the same user, found by the provider's id for them.
    const again = new Browser();
    await loginWith(again, { ...someone, name: 'Ada King' });
    assert.equal((await (await again.get('/auth/me')).json()).id, user.id);
  });

  test("an email the provider doesn't vouch for: the user starts unverified and gets the verification email", async () => {
    const browser = new Browser();
    const someone = person({ email_verified: false });
    await loginWith(browser, someone);
    const user = await (await browser.get('/auth/me')).json();
    assert.equal(user.emailVerified, false);
    const emails = await db.owner`
      SELECT payload ->> 'subject' AS subject FROM ub_jobs.jobs
      WHERE kind = 'send_email' AND payload ->> 'to' = ${someone.email!}`;
    assert.deepEqual(
      emails.map((e) => e.subject),
      ['Confirm your email address'],
    );
  });

  test('no email from the provider: refused', async () => {
    const back = await loginWith(new Browser(), person({ email: undefined }));
    assert.equal(back.origin + back.pathname, `${APP}/login`);
    assert.equal(back.searchParams.get('error'), 'email_not_found');
  });

  test('cancelled at the provider: back to the login page with an error', async () => {
    const back = await loginWith(new Browser(), null);
    assert.equal(back.origin + back.pathname, `${APP}/login`);
    assert.equal(back.searchParams.get('error'), 'access_denied');
  });

  test('linking to an existing user: only when both emails are verified', async () => {
    // A password account that never confirmed its address: not linked (someone may have signed up with another
    // person's email).
    const email = `user-${randomUUID()}@example.com`;
    const owner = await signup(email);
    let back = await loginWith(new Browser(), person({ email }));
    assert.equal(back.searchParams.get('error'), 'account_not_linked');

    // Confirmed: the provider's verified email links to it.
    await verify(owner.id);
    const browser = new Browser();
    back = await loginWith(browser, person({ email }));
    assert.equal(back.toString(), `${APP}/projects`);
    assert.equal((await (await browser.get('/auth/me')).json()).id, owner.id);

    // The provider doesn't vouch for the email: not linked.
    const other = `user-${randomUUID()}@example.com`;
    await verify((await signup(other)).id);
    back = await loginWith(new Browser(), person({ email: other, email_verified: false }));
    assert.equal(back.searchParams.get('error'), 'account_not_linked');
  });

  test('the login is bound to the browser that started it', async () => {
    const browser = new Browser();
    provider.next(person());
    const started = await browser.post('/auth/sign-in/social', { provider: 'oidc', callbackURL: `${APP}/projects` });
    const authorized = await browser.request('GET', (await started.json()).url);
    // Another browser (no state cookie) opens the callback: no session.
    const elsewhere = new Browser();
    const callback = await elsewhere.request('GET', authorized.headers.get('location')!);
    assert.equal(callback.status, 302);
    assert.match(callback.headers.get('location')!, /error=/);
    assert.ok(!elsewhere.cookies.has('unobase_session'));
  });

  test('the frontend address must be trusted (no open redirect)', async () => {
    const response = await new Browser().post('/auth/sign-in/social', {
      provider: 'oidc',
      callbackURL: 'https://evil.example/steal',
    });
    assert.equal(response.status, 403);
  });

  test('GET /auth/providers/<provider>/login: starts it in this browser, back to a path of the frontend', async () => {
    const browser = new Browser();
    let back = await openLogin(browser, person(), 'redirect=/projects?tab=2');
    assert.equal(back.toString(), `${APP}/projects?tab=2`);
    assert.ok(browser.cookies.has('unobase_session'));
    // Another site is never the target.
    back = await openLogin(new Browser(), person(), 'redirect=//evil.example/x');
    assert.equal(back.toString(), `${APP}/`);
    const unknown = await new Browser().get('/auth/providers/myspace/login');
    assert.equal(unknown.status, 404);
  });

  test('token mode: a one-time code in the URL, exchanged once for the session token', async () => {
    const browser = new Browser();
    const someone = person();
    const finish = await openLogin(browser, someone, 'mode=token&redirect=/projects');
    assert.equal(finish.origin + finish.pathname, `${base}/auth/providers/finish`);
    const finished = await browser.request('GET', finish.toString());
    assert.equal(finished.status, 302);
    assert.ok(!browser.cookies.has('unobase_session'), 'no session stays in the browser');
    const back = new URL(finished.headers.get('location')!);
    assert.equal(back.origin + back.pathname, `${APP}/projects`);
    const code = back.searchParams.get('login_code')!;
    assert.ok(code);

    const app = new Browser();
    const exchanged = await app.post('/auth/one-time-token/verify', { token: code });
    assert.equal(exchanged.status, 200);
    const { session, user } = (await exchanged.json()) as { session: { token: string }; user: { email: string } };
    assert.equal(user.email, someone.email);
    assert.ok(!app.cookies.has('unobase_session'), 'token mode sets no cookie');
    const me = await fetch(`${base}/auth/me`, { headers: { Authorization: `Bearer ${session.token}` } });
    assert.equal(((await me.json()) as { email: string }).email, someone.email);

    const twice = await new Browser().post('/auth/one-time-token/verify', { token: code });
    assert.notEqual(twice.status, 200);
    // Without a session, finish sends the browser to the login page; another site is never the target.
    const lost = await new Browser().get('/auth/providers/finish?redirect=//evil.example');
    assert.equal(lost.headers.get('location'), `${APP}/login?error=no_session`);
  });

  test('the ways to log in: listed, linked from the settings, never the last one removed', async () => {
    const email = `user-${randomUUID()}@example.com`;
    const account = await signup(email);
    await verify(account.id);
    const settings = new Browser();
    settings.cookies.set('unobase_session', account.token);

    const listed = await settings.request('GET', `${base}/auth/list-accounts`, undefined, { Origin: APP });
    assert.equal(listed.headers.get('access-control-allow-origin'), APP);
    assert.equal(listed.headers.get('access-control-allow-credentials'), 'true');
    let list = await listed.json();
    assert.deepEqual(
      list.map((a: { providerId: string }) => a.providerId),
      ['credential'],
    );

    // Link the provider while logged in (its email may differ: here the same).
    provider.next(person({ email }));
    const started = await settings.post('/auth/link-social', { provider: 'oidc', callbackURL: `${APP}/settings` });
    assert.equal(started.status, 200, await started.clone().text());
    const authorized = await settings.request('GET', (await started.json()).url);
    const callback = await settings.request('GET', authorized.headers.get('location')!);
    assert.equal(callback.headers.get('location'), `${APP}/settings`);
    list = await (await settings.get('/auth/list-accounts')).json();
    assert.deepEqual(list.map((a: { providerId: string }) => a.providerId).sort(), ['credential', 'oidc']);

    // Unlinked again: the password stays.
    const linked = list.find((a: { providerId: string }) => a.providerId === 'oidc');
    const unlinked = await settings.post('/auth/unlink-account', { accountId: linked.id });
    assert.equal(unlinked.status, 200, await unlinked.clone().text());
    list = await (await settings.get('/auth/list-accounts')).json();
    assert.deepEqual(
      list.map((a: { providerId: string }) => a.providerId),
      ['credential'],
    );

    // A provider-only user can't remove their only way to log in.
    const only = new Browser();
    await loginWith(only, person());
    const [onlyAccount] = await (await only.get('/auth/list-accounts')).json();
    const removed = await only.post('/auth/unlink-account', { accountId: onlyAccount.id });
    assert.equal(removed.status, 400);
    assert.equal((await removed.json()).code, 'FAILED_TO_UNLINK_LAST_ACCOUNT');
  });

  test("Better Auth's other endpoints are not served", async () => {
    const user = new Browser();
    user.cookies.set('unobase_session', (await signup(`user-${randomUUID()}@example.com`)).token);
    for (const path of ['/auth/sign-up/email', '/auth/sign-in/email', '/auth/update-user', '/auth/delete-user']) {
      const response = await user.post(path, {});
      assert.equal(response.status, 404, path);
    }
  });
});

describe('auth.password-login=false', () => {
  test('the password endpoints answer 404; the providers still work', async () => {
    const port = await freePort();
    const only = await start({
      env: {
        ...db.env(),
        'backend.port': String(port),
        'auth.password-login': 'false',
        'auth.providers.oidc.issuer': provider.issuer,
        'auth.providers.oidc.client-id': provider.clientId,
        'auth.providers.oidc.client-secret': provider.clientSecret,
        'auth.providers.oidc.name': 'Single sign-on',
      },
      handleSignals: false,
    });
    try {
      const call = (method: string, path: string) =>
        fetch(`http://localhost:${port}${path}`, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: method === 'POST' ? JSON.stringify({ email: 'a@example.com', password: PASSWORD }) : undefined,
        });
      for (const path of ['/auth/signup', '/auth/login', '/auth/forgot-password', '/auth/reset-password']) {
        assert.equal((await call('POST', path)).status, 404, path);
      }
      const providers = await (await call('GET', '/auth/providers')).json();
      assert.deepEqual(providers, {
        password: false,
        emailLogin: false,
        passkeys: false,
        twoFactor: false,
        providers: [{ id: 'oidc', name: 'Single sign-on' }],
      });
    } finally {
      await only.close();
    }
  });
});
