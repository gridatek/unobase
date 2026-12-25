/**
 * Login providers (docs/auth/social-login.md) against a fake OpenID Connect provider (fake-oidc.ts), set up as the generic
 * provider (auth.providers.oidc.*), on a real server and PostgreSQL migrated by Flyway. Needs Docker.
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { after, before, describe, test } from 'node:test';

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

import { Browser } from './browser.ts';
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
  });
});

after(async () => {
  await server?.close();
  await provider?.stop();
  await db?.stop();
});

/** A login with the provider, as the frontend's page starts it. Answers where the backend finally sends the browser. */
const loginWith = async (browser: Browser, user: FakeUser | null, page = '/projects') =>
  new URL(await browser.loginWith(provider, user, page));
const newBrowser = () => new Browser(base, base, APP);

const person = (overrides: Partial<FakeUser> = {}): FakeUser => ({
  sub: randomUUID(),
  email: `user-${randomUUID()}@example.com`,
  email_verified: true,
  name: 'Ada Lovelace',
  ...overrides,
});

const signup = (email: string, browser = newBrowser()) => browser.signUp(email, PASSWORD);

const verify = (id: string) => db.owner`UPDATE ub.users SET email_verified = true WHERE id = ${id}`;

describe('login providers', () => {
  test('GET /api/auth/config: the buttons to show', async () => {
    const response = await newBrowser().get('/api/auth/config');
    assert.deepEqual(await response.json(), {
      mode: 'default',
      password: true,
      emailLogin: false,
      passkeys: false,
      twoFactor: false,
      providers: [{ id: 'oidc', name: 'Test SSO' }],
    });
  });

  test('the buttons of every provider that is on, in a fixed order, the OpenID Connect one last, by its name; none', async () => {
    const buttons = async (settings: Record<string, string>) => {
      const other = await start({ env: { ...db.env(), ...settings } });
      try {
        const response = await fetch(`http://localhost:${other.port}/api/auth/config`);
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
    const browser = newBrowser();
    const someone = person();
    const back = await loginWith(browser, someone);
    assert.equal(back.toString(), `${APP}/projects`);
    assert.ok(browser.cookies.has('unobase_session'));
    const user = (await browser.user())!;
    assert.deepEqual([user.email, user.emailVerified, user.roles], [someone.email, true, ['user']]);
    const accounts = await db.owner`
      SELECT provider_id AS "providerId", account_id AS "accountId" FROM ub.accounts WHERE user_id = ${user.id}`;
    assert.deepEqual(
      accounts.map((a) => [a.providerId, a.accountId]),
      [['oidc', someone.sub]],
    );

    // Again: the same user, found by the provider's id for them.
    const again = newBrowser();
    await loginWith(again, { ...someone, name: 'Ada King' });
    assert.equal((await again.user())?.id, user.id);
  });

  test("an email the provider doesn't vouch for: the user starts unverified and gets the verification email", async () => {
    const browser = newBrowser();
    const someone = person({ email_verified: false });
    await loginWith(browser, someone);
    assert.equal((await browser.user())?.emailVerified, false);
    const emails = await db.owner`
      SELECT payload ->> 'subject' AS subject FROM ub.jobs
      WHERE kind = 'send_email' AND payload ->> 'to' = ${someone.email!}`;
    assert.deepEqual(
      emails.map((e) => e.subject),
      ['Confirm your email address'],
    );
  });

  test('no email from the provider: refused', async () => {
    const back = await loginWith(newBrowser(), person({ email: undefined }));
    assert.equal(back.origin + back.pathname, `${APP}/login`);
    assert.equal(back.searchParams.get('error'), 'email_not_found');
  });

  test('cancelled at the provider: back to the login page with an error', async () => {
    const back = await loginWith(newBrowser(), null);
    assert.equal(back.origin + back.pathname, `${APP}/login`);
    assert.equal(back.searchParams.get('error'), 'access_denied');
  });

  test('a banned user: back to the login page, not logged in', async () => {
    const user = person();
    const first = newBrowser();
    await loginWith(first, user);
    await db.owner`UPDATE ub.users SET banned = true WHERE id = ${(await first.user())!.id}`;
    const browser = newBrowser();
    const back = await loginWith(browser, user);
    assert.equal(back.origin + back.pathname, `${APP}/login`);
    assert.equal(back.searchParams.get('error'), 'BANNED_USER');
    assert.equal(await browser.user(), null);
  });

  test('linking to an existing user: only when both emails are verified', async () => {
    // A password account that never confirmed its address: not linked (someone may have signed up with another
    // person's email).
    const email = `user-${randomUUID()}@example.com`;
    const owner = await signup(email);
    let back = await loginWith(newBrowser(), person({ email }));
    assert.equal(back.searchParams.get('error'), 'account_not_linked');

    // Confirmed: the provider's verified email links to it.
    await verify(owner.id);
    const browser = newBrowser();
    back = await loginWith(browser, person({ email }));
    assert.equal(back.toString(), `${APP}/projects`);
    assert.equal((await browser.user())?.id, owner.id);

    // The provider doesn't vouch for the email: not linked.
    const other = `user-${randomUUID()}@example.com`;
    await verify((await signup(other)).id);
    back = await loginWith(newBrowser(), person({ email: other, email_verified: false }));
    assert.equal(back.searchParams.get('error'), 'account_not_linked');
  });

  /** "Forgot password?", up to the new one, by whoever reads the emails. */
  async function resetPassword(email: string, newPassword: string): Promise<void> {
    const browser = newBrowser();
    assert.equal((await browser.post('/api/auth/request-password-reset', { email })).status, 200);
    const [sent] = await db.owner<{ text: string }[]>`
      SELECT payload ->> 'text' AS text FROM ub.jobs
      WHERE kind = 'send_email' AND payload ->> 'to' = ${email} AND payload ->> 'subject' = 'Reset your password'`;
    const token = /reset-password\/(\w+)/.exec(sent!.text)![1];
    assert.equal((await browser.post('/api/auth/reset-password', { token, newPassword })).status, 200);
  }

  test('a password reset on an address never confirmed: the provider that made the account no longer opens it', async () => {
    const email = `user-${randomUUID()}@example.com`;
    // Someone else's account at a provider that doesn't check addresses.
    const stranger = person({ email, email_verified: false });
    const theirs = newBrowser();
    await loginWith(theirs, stranger);
    const { id } = (await theirs.user())!;

    await resetPassword(email, 'the-owners-password');
    assert.equal(await theirs.user(), null);
    const again = newBrowser();
    const back = await loginWith(again, stranger);
    assert.equal(await again.user(), null);
    assert.equal(back.searchParams.get('error'), 'account_not_linked');

    const owner = newBrowser();
    assert.equal((await owner.post('/api/auth/sign-in/email', { email, password: 'the-owners-password' })).status, 200);
    const user = (await owner.user())!;
    assert.deepEqual([user.id, user.emailVerified], [id, true]);
  });

  test('a password reset on a confirmed address: the provider still works, beside the password', async () => {
    const someone = person();
    const browser = newBrowser();
    await loginWith(browser, someone);
    const { id } = (await browser.user())!;
    await resetPassword(someone.email!, 'my-first-password');
    const again = newBrowser();
    await loginWith(again, someone);
    assert.equal((await again.user())?.id, id);
    const byPassword = await newBrowser().post('/api/auth/sign-in/email', { email: someone.email, password: 'my-first-password' });
    assert.equal(byPassword.status, 200);
  });

  test('the login is bound to the browser that started it', async () => {
    const browser = newBrowser();
    provider.next(person());
    const started = await browser.post('/api/auth/sign-in/social', { provider: 'oidc' });
    const authorized = await browser.request('GET', (await started.json()).url);
    // Another browser (no state cookie) opens the callback: no session.
    const elsewhere = newBrowser();
    const callback = await elsewhere.request('GET', authorized.headers.get('location')!);
    assert.equal(callback.status, 302);
    assert.match(callback.headers.get('location')!, /error=/);
    assert.ok(!elsewhere.cookies.has('unobase_session'));
  });

  test('the frontend address must be trusted (no open redirect)', async () => {
    const response = await newBrowser().post('/api/auth/sign-in/social', {
      provider: 'oidc',
      callbackURL: 'https://evil.example/steal',
    });
    assert.equal(response.status, 403);
  });

  test('without cookies (a mobile app): a one-time code in the URL, exchanged once for the session token', async () => {
    const browser = newBrowser();
    const someone = person();
    const finish = new URL(await browser.openLogin(provider, someone, '/projects'));
    assert.equal(finish.origin + finish.pathname, `${base}/api/auth/providers/finish`);
    const finished = await browser.request('GET', finish.toString());
    assert.equal(finished.status, 302);
    assert.ok(!browser.cookies.has('unobase_session'), 'no session stays in the browser');
    const back = new URL(finished.headers.get('location')!);
    assert.equal(back.origin + back.pathname, `${APP}/projects`);
    const code = back.searchParams.get('login_code')!;
    assert.ok(code);

    const app = newBrowser();
    const exchanged = await app.post('/api/auth/one-time-token/verify', { token: code });
    assert.equal(exchanged.status, 200);
    const { session, user } = (await exchanged.json()) as { session: { token: string }; user: { email: string } };
    assert.equal(user.email, someone.email);
    const mine = await fetch(`${base}/api/rpc/list_my_projects`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(mine.status, 200);

    const twice = await newBrowser().post('/api/auth/one-time-token/verify', { token: code });
    assert.notEqual(twice.status, 200);
    // Without a session, finish sends the browser to the login page; another site is never the target.
    const lost = await newBrowser().get('/api/auth/providers/finish?redirect=//evil.example');
    assert.equal(lost.headers.get('location'), `${APP}/login?error=no_session`);
  });

  test('the ways to log in: listed, linked from the settings, never the last one removed', async () => {
    const email = `user-${randomUUID()}@example.com`;
    const settings = newBrowser();
    await verify((await signup(email, settings)).id);
    // Another site is never the target; nor a provider that isn't on.
    const evil = new URL(await newBrowser().openLogin(provider, person(), '//evil.example/x'));
    assert.equal(evil.searchParams.get('redirect'), '/');
    assert.equal((await newBrowser().get('/api/auth/providers/myspace/login')).status, 404);

    const listed = await settings.request('GET', `${base}/api/auth/list-accounts`, undefined, { Origin: APP });
    assert.equal(listed.headers.get('access-control-allow-origin'), APP);
    assert.equal(listed.headers.get('access-control-allow-credentials'), 'true');
    let list = await listed.json();
    assert.deepEqual(
      list.map((a: { providerId: string }) => a.providerId),
      ['credential'],
    );

    // Link the provider while logged in (its email may differ: here the same).
    provider.next(person({ email }));
    const started = await settings.post('/api/auth/link-social', { provider: 'oidc', callbackURL: '/settings' });
    assert.equal(started.status, 200, await started.clone().text());
    const authorized = await settings.request('GET', (await started.json()).url);
    const callback = await settings.request('GET', authorized.headers.get('location')!);
    assert.equal(callback.headers.get('location'), `${APP}/settings`);
    list = await (await settings.get('/api/auth/list-accounts')).json();
    assert.deepEqual(list.map((a: { providerId: string }) => a.providerId).sort(), ['credential', 'oidc']);

    // Unlinked again: the password stays.
    const linked = list.find((a: { providerId: string }) => a.providerId === 'oidc');
    const unlinked = await settings.post('/api/auth/unlink-account', { accountId: linked.id });
    assert.equal(unlinked.status, 200, await unlinked.clone().text());
    list = await (await settings.get('/api/auth/list-accounts')).json();
    assert.deepEqual(
      list.map((a: { providerId: string }) => a.providerId),
      ['credential'],
    );

    // A provider-only user can't remove their only way to log in.
    const only = newBrowser();
    await loginWith(only, person());
    const [onlyAccount] = await (await only.get('/api/auth/list-accounts')).json();
    const removed = await only.post('/api/auth/unlink-account', { accountId: onlyAccount.id });
    assert.equal(removed.status, 400);
    assert.equal((await removed.json()).code, 'FAILED_TO_UNLINK_LAST_ACCOUNT');
  });

});

describe('auth.password-login=false', () => {
  test('no login by password; the providers still work', async () => {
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
    });
    try {
      const call = (method: string, path: string) =>
        fetch(`http://localhost:${port}${path}`, {
          method,
          headers: { 'Content-Type': 'application/json', Origin: APP },
          body: method === 'POST' ? JSON.stringify({ email: 'a@example.com', password: PASSWORD, name: '' }) : undefined,
        });
      for (const path of ['/api/auth/sign-up/email', '/api/auth/sign-in/email']) {
        assert.equal((await call('POST', path)).status, 400, path);
      }
      const providers = await (await call('GET', '/api/auth/config')).json();
      assert.deepEqual(providers, {
        mode: 'default',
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
