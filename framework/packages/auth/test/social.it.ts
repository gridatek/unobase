/**
 * Login providers (docs/auth/social-login.md) against a fake OpenID Connect provider (fake-oidc.ts), set up as the generic
 * provider (auth.providers.oidc.*), then the well-known ones against copies of them (known-providers.ts), on a real
 * server and PostgreSQL migrated by Flyway. Needs Docker.
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

import { Browser } from './browser.ts';
import { FakeOidcProvider, type FakeUser } from './fake-oidc.ts';
import { chooseUser, dialogToken, freePort, PROVIDER_SETTINGS, startProviders } from './known-providers.ts';
import { SoftAuthenticator } from './soft-authenticator.ts';

const APP = 'http://localhost:10100';
const PASSWORD = 'correct-horse-battery';

let db: Database;
let provider: FakeOidcProvider;
let server: RunningServer;
let base: string;

/** A backend with the provider on, at its own address: providers send users back to it. */
async function serve(settings: Record<string, string> = {}): Promise<{ server: RunningServer; base: string }> {
  const port = await freePort();
  const base = `http://localhost:${port}`;
  const server = await start({
    env: {
      ...db.env(),
      port: String(port),
      url: base,
      'auth.providers.oidc.issuer': provider.issuer,
      'auth.providers.oidc.client-id': provider.clientId,
      'auth.providers.oidc.client-secret': provider.clientSecret,
      'auth.providers.oidc.name': 'Test SSO',
      // The frontend on another origin (docs/deploy/README.md): Better Auth's answers carry the CORS headers too.
      'frontends.web.url': 'http://localhost:10100',
      'frontends.dashboard.url': APP,
      ...settings,
    },
  });
  return { server, base };
}

/** The same with other settings, for one test: a new browser on it. */
async function withSettings(settings: Record<string, string>, work: (open: () => Browser) => Promise<void>): Promise<void> {
  const other = await serve(settings);
  try {
    await work(() => new Browser(other.base, other.base, APP));
  } finally {
    await other.server.close();
  }
}

before(async () => {
  db = await startDatabase();
  provider = new FakeOidcProvider();
  await provider.start();
  ({ server, base } = await serve());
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

/** A confirmed account with a password, logged in. */
async function member(browser = newBrowser()): Promise<{ id: string; email: string; token: string; browser: Browser }> {
  const email = `user-${randomUUID()}@example.com`;
  const { id, token } = await signup(email, browser);
  await verify(id);
  return { id, email, token, browser };
}

/** Links the provider from the settings, up to where the browser comes back. */
async function link(browser: Browser, user: FakeUser): Promise<URL> {
  const started = await browser.post('/api/auth/link-social', { provider: 'oidc', callbackURL: '/settings', errorCallbackURL: '/settings' });
  assert.equal(started.status, 200, await started.clone().text());
  return new URL(await browser.throughProvider(provider, user, (await started.json()).url));
}

type Account = { id: string; providerId: string };
const accounts = async (browser: Browser): Promise<Account[]> => (await browser.get('/api/auth/list-accounts')).json();
const ways = async (browser: Browser) => (await accounts(browser)).map((a) => a.providerId).sort();

/** Removes a way to log in: 'ok', or why not. */
async function unlink(browser: Browser, providerId: string): Promise<string> {
  const account = (await accounts(browser)).find((a) => a.providerId === providerId)!;
  const answer = await browser.post('/api/auth/unlink-account', { accountId: account.id });
  return answer.status === 200 ? 'ok' : (await answer.json()).code;
}

const emailsTo = async (address: string) =>
  [...(await db.owner<{ subject: string; text: string }[]>`
    SELECT payload ->> 'subject' AS subject, payload ->> 'text' AS text FROM ub.jobs
    WHERE kind = 'send_email' AND payload ->> 'to' = ${address} ORDER BY id`)];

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
    assert.deepEqual((await emailsTo(someone.email!)).map((e) => e.subject), ['Confirm your email address']);
  });

  test('started by an app that says its name: the login comes back to it, and so does the link of its email', async () => {
    const url = { web: 'https://shop.example.com', dashboard: 'https://admin.example.com' };
    const settings = { 'frontends.web.url': url.web, 'frontends.dashboard.url': url.dashboard, 'auth.require-verified-email': 'true' };
    await withSettings(settings, async (open) => {
      for (const app of ['dashboard', 'web'] as const) {
        const someone = person({ email_verified: false });
        // The account it makes, then a login to one that isn't confirmed: each sends a link.
        for (const sent of [1, 2]) {
          assert.equal(await open().loginWith(provider, someone, '/projects', app), `${url[app]}/login?error=email_not_verified`);
          const emails = await db.owner<{ payload: { auth: { link: string; app: string } } }[]>`
            SELECT payload FROM ub.jobs WHERE payload ->> 'to' = ${someone.email!} ORDER BY id`;
          assert.equal(emails.length, sent);
          const { auth } = emails.at(-1)!.payload;
          assert.deepEqual([auth.app, new URL(auth.link).searchParams.get('callbackURL')], [app, `${url[app]}/projects`]);
          await db.owner`UPDATE ub.verifications SET created_at = created_at - interval '2 minutes'`;
        }
      }
    });
  });

  test("an app that names no page: its own login page for the errors, its first page for the rest", async () => {
    const url = { web: APP, dashboard: 'https://admin.example.com' };
    await withSettings({ 'frontends.dashboard.url': url.dashboard }, async (open) => {
      for (const app of ['dashboard', 'web'] as const) {
        const cancelled = new URL(await open().loginWith(provider, null, '/projects', app));
        assert.deepEqual([`${cancelled.origin}${cancelled.pathname}`, cancelled.searchParams.get('error')], [`${url[app]}/login`, 'access_denied']);

        // From the settings, a provider to link to the account.
        const { email, browser } = await member(open());
        const linking = async (user: FakeUser | null) => {
          const started = await browser.post('/api/auth/link-social', { provider: 'oidc' }, { 'Unobase-App': app });
          assert.equal(started.status, 200);
          return new URL(await browser.throughProvider(provider, user, (await started.json()).url));
        };
        const refused = await linking(null);
        assert.deepEqual([`${refused.origin}${refused.pathname}`, refused.searchParams.get('error')], [`${url[app]}/login`, 'access_denied']);
        assert.equal((await linking(person({ email }))).href, `${url[app]}/`);
      }
    });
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

  test('ten minutes at the provider, for the browser too', async () => {
    const started = await newBrowser().post('/api/auth/sign-in/social', { provider: 'oidc' });
    assert.match(started.headers.getSetCookie().find((cookie) => cookie.includes('state='))!, /Max-Age=600;/);
  });

  test('the same login sent twice at once: linked once, and the provider still opens the account', async () => {
    const { id, email, browser } = await member();
    const user = { sub: randomUUID(), email, email_verified: true };
    const idToken = { token: provider.accessToken({ ...user, aud: provider.clientId }) };
    const sent = await Promise.all(
      Array.from({ length: 4 }, () => newBrowser().post('/api/auth/sign-in/social', { provider: 'oidc', idToken })),
    );
    assert.ok(sent.some((answer) => answer.status === 200));
    assert.deepEqual(await ways(browser), ['credential', 'oidc']);
    const again = newBrowser();
    await loginWith(again, user);
    assert.equal((await again.user())?.id, id);
  });
});

describe('linking and unlinking', () => {
  test('from the settings: listed, linked, unlinked', async () => {
    const { id, email, browser } = await member();
    const listed = await browser.request('GET', `${base}/api/auth/list-accounts`, undefined, { Origin: APP });
    assert.equal(listed.headers.get('access-control-allow-origin'), APP);
    assert.equal(listed.headers.get('access-control-allow-credentials'), 'true');
    assert.deepEqual(await ways(browser), ['credential']);
    assert.equal((await link(browser, person({ email }))).href, `${APP}/settings`);
    assert.deepEqual(await ways(browser), ['credential', 'oidc']);

    // Better Auth asks for a login less than a day old.
    await db.owner`UPDATE ub.sessions SET created_at = now() - interval '25 hours' WHERE user_id = ${id}`;
    assert.equal(await unlink(browser, 'oidc'), 'SESSION_NOT_FRESH');
    await db.owner`UPDATE ub.sessions SET created_at = now() WHERE user_id = ${id}`;
    assert.equal(await unlink(browser, 'oidc'), 'ok');
    assert.deepEqual(await ways(browser), ['credential']);
  });

  test("refused: an address the provider doesn't vouch for, or another one", async () => {
    const { email, browser } = await member();
    const error = async (user: FakeUser) => (await link(browser, user)).searchParams.get('error');
    assert.equal(await error(person({ email, email_verified: false })), 'unable_to_link_account');
    assert.equal(await error(person()), 'email_does_not_match');
    assert.deepEqual(await ways(browser), ['credential']);
  });

  test('an email tells the user: linked by a login, or from the settings; not at the signup', async () => {
    const linked = async (address: string) =>
      (await emailsTo(address)).filter((e) => e.subject === 'A login provider was linked to your account');
    const byLogin = await member();
    await loginWith(newBrowser(), person({ email: byLogin.email }));
    const [sent, ...others] = await linked(byLogin.email);
    assert.match(sent!.text, /Test SSO/);
    assert.equal(others.length, 0);

    const fromSettings = await member();
    await link(fromSettings.browser, person({ email: fromSettings.email }));
    assert.equal((await linked(fromSettings.email)).length, 1);

    const someone = person();
    await loginWith(newBrowser(), someone);
    assert.deepEqual(await linked(someone.email!), []);
  });

  test('never the last way to log in', async () => {
    const browser = newBrowser();
    await loginWith(browser, person());
    assert.equal(await unlink(browser, 'oidc'), 'FAILED_TO_UNLINK_LAST_ACCOUNT');
  });

  test("a password isn't a way to log in with auth.password-login: false", async () => {
    const { email } = await member();
    await withSettings({ 'auth.password-login': 'false' }, async (open) => {
      const browser = open();
      await loginWith(browser, person({ email }));
      assert.deepEqual(await ways(browser), ['credential', 'oidc']);
      assert.equal(await unlink(browser, 'oidc'), 'FAILED_TO_UNLINK_LAST_ACCOUNT');
    });
  });

  test('a passkey is one: the provider can go, then the passkey is the last', async () => {
    const settings = { 'auth.passkeys.enabled': 'true', 'auth.passkeys.rp-id': 'localhost', 'auth.passkeys.rp-name': 'Test' };
    await withSettings(settings, async (open) => {
      const browser = open();
      await loginWith(browser, person());
      const options = await (await browser.get('/api/auth/passkey/generate-register-options')).json();
      const added = await browser.post('/api/auth/passkey/verify-registration', { response: new SoftAuthenticator(APP).create(options) });
      const { id } = await added.json();
      assert.equal(await unlink(browser, 'oidc'), 'ok');
      const removed = await browser.post('/api/auth/passkey/delete-passkey', { id });
      assert.deepEqual([removed.status, (await removed.json()).code], [400, 'FAILED_TO_UNLINK_LAST_ACCOUNT']);
    });
  });

  test('a code by email is one, at a confirmed address', async () => {
    await withSettings({ 'auth.email-login.enabled': 'true', 'auth.email-login.signup': 'true' }, async (open) => {
      const browser = open();
      await loginWith(browser, person({ email_verified: false }));
      assert.equal(await unlink(browser, 'oidc'), 'FAILED_TO_UNLINK_LAST_ACCOUNT');
      await verify((await browser.user())!.id);
      assert.equal(await unlink(browser, 'oidc'), 'ok');
    });
  });
});

describe('without cookies (a mobile app)', () => {
  const exchange = async (code: string) => newBrowser().post('/api/auth/one-time-token/verify', { token: code });

  test("a login: a one-time code in the URL, with the app's state, exchanged once for the session token", async () => {
    const browser = newBrowser();
    const someone = person();
    const back = new URL(await browser.openLogin(provider, someone, '/projects', 'made-by-the-app'));
    assert.equal(back.origin + back.pathname, `${APP}/projects`);
    assert.equal(back.searchParams.get('state'), 'made-by-the-app');
    const code = back.searchParams.get('login_code')!;

    const exchanged = await exchange(code);
    assert.equal(exchanged.status, 200);
    assert.equal((await exchanged.json()).user.email, someone.email);
    const mine = await fetch(`${base}/api/rpc/list_my_projects`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${exchanged.headers.get('set-auth-token')!}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(mine.status, 200);
    assert.notEqual((await exchange(code)).status, 200);
  });

  test("the browser's own session stays as it is: no other in its place, and none becomes a code", async () => {
    const { id, browser } = await member();
    await browser.openLogin(provider, person());
    assert.equal((await browser.user())?.id, id);
    assert.equal((await browser.get('/api/auth/providers/finish?redirect=/&state=x')).status, 404);
    assert.equal((await browser.user())?.id, id);
  });

  test('refused: no state of the app, another site, a provider that is off', async () => {
    assert.equal((await newBrowser().get('/api/auth/providers/oidc/login?redirect=/')).status, 400);
    const evil = new URL(await newBrowser().openLogin(provider, person(), '//evil.example/x'));
    assert.equal(evil.origin + evil.pathname, `${APP}/`);
    assert.equal((await newBrowser().get('/api/auth/providers/myspace/login?state=x')).status, 404);
  });

  test("the link of the verification email goes to the app's page", async () => {
    const someone = person({ email_verified: false });
    await newBrowser().openLogin(provider, someone, '/projects');
    const [sent] = await emailsTo(someone.email!);
    const opened = await newBrowser().request('GET', /http\S+verify-email\S+/.exec(sent!.text)![0]);
    assert.equal(opened.headers.get('location'), `${APP}/projects`);
  });

  test("the provider doesn't answer: back to the login page, which says so", async () => {
    await withSettings({ 'auth.providers.oidc.issuer': 'http://127.0.0.1:9' }, async (open) => {
      const answer = await open().get('/api/auth/providers/oidc/login?redirect=/&state=x');
      assert.equal(answer.headers.get('location'), `${APP}/login?error=oauth_provider_not_found`);
    });
  });

  /** As the app does with its token: the address of the provider's page, to open in the phone's browser. */
  async function startLink(token: string): Promise<string> {
    const answer = await fetch(`${base}/api/auth/link-social`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'oidc', callbackURL: '/settings', errorCallbackURL: '/settings' }),
    });
    return ((await answer.json()) as { url: string }).url;
  }
  const openLink = (phone: Browser, url: string) =>
    phone.get(`/api/auth/providers/oidc/link?url=${encodeURIComponent(url)}`);

  test("linking: the app's request, opened in the phone's browser", async () => {
    const { email, token, browser } = await member();
    const phone = newBrowser();
    const opened = await openLink(phone, await startLink(token));
    assert.equal(opened.status, 302);
    const back = await phone.throughProvider(provider, person({ email }), opened.headers.get('location')!);
    assert.equal(back, `${APP}/settings`);
    assert.deepEqual(await ways(browser), ['credential', 'oidc']);
    assert.equal(await phone.user(), null);
  });

  test("linking refused: an address not confirmed, another page than the provider's, a login", async () => {
    // Else someone who signed up with another person's address could send them this link, and get their provider.
    const stranger = await signup(`user-${randomUUID()}@example.com`);
    const unconfirmed = await openLink(newBrowser(), await startLink(stranger.token));
    assert.equal(unconfirmed.headers.get('location'), `${APP}/settings?error=email_not_verified`);

    const refused = `${APP}/login?error=state_mismatch`;
    const url = new URL(await startLink((await member()).token));
    const evil = await openLink(newBrowser(), `https://evil.example/authorize${url.search}`);
    assert.equal(evil.headers.get('location'), refused);
    const login = await newBrowser().post('/api/auth/sign-in/social', { provider: 'oidc' });
    const phone = newBrowser();
    assert.equal((await openLink(phone, (await login.json()).url)).headers.get('location'), refused);
    assert.equal(phone.cookies.size, 0);
  });

});

describe('Google, GitHub, Apple, Microsoft and Facebook', () => {
  let backend: { server: RunningServer; base: string };
  let stop: () => Promise<void>;
  const open = () => new Browser(backend.base, backend.base, APP);

  before(async () => {
    backend = await serve(PROVIDER_SETTINGS);
    // On each one's login page: Ada, whom the app doesn't know; Grace, whose address has an account in it; and Alan.
    const people = (domain: string, alan: object) => [
      { name: 'Ada Lovelace', email: `ada@${domain}` },
      { name: 'Grace Hopper', email: `grace@${domain}` },
      { name: 'Alan Turing', ...alan },
    ];
    stop = await startProviders(backend.base, {
      google: people('google.example', { email: 'alan@google.example', email_verified: false }),
      github: people('github.example', {}),
      apple: people('apple.example', { email: 'alan@apple.example', is_private_email: true }),
      microsoft: people('microsoft.example', { email: 'alan@microsoft.example' }),
      facebook: people('facebook.example', {}),
    });
  });

  after(async () => {
    await stop?.();
    await backend?.server.close();
  });

  /** From the app's button to where the browser comes back. */
  async function through(browser: Browser, id: string, name: string, path = 'sign-in/social'): Promise<URL> {
    const started = await browser.post(`/api/auth/${path}`, { provider: id, callbackURL: '/projects', errorCallbackURL: '/login' });
    assert.equal(started.status, 200, await started.clone().text());
    return chooseUser(browser, (await started.json()).url, name);
  }

  // Whether the provider says that the address is the user's.
  for (const [id, vouches] of Object.entries({ google: true, github: true, apple: true, microsoft: false, facebook: false })) {
    test(`${id}: a new user, ${vouches ? 'confirmed' : 'with an address to confirm'}, who comes back`, async () => {
      const email = `ada@${id}.example`;
      const browser = open();
      assert.equal((await through(browser, id, 'Ada Lovelace')).href, `${APP}/projects`);
      const user = await browser.user();
      assert.deepEqual([user?.email, user?.name, user?.emailVerified], [email, 'Ada Lovelace', vouches]);
      assert.equal((await emailsTo(email)).length, vouches ? 0 : 1);

      // Apple gives the name the first time only.
      const again = open();
      await through(again, id, 'Ada Lovelace');
      assert.deepEqual(await again.user(), user);
    });

    test(`${id}: the address of an account, ${vouches ? 'linked to it' : 'never linked to it'}`, async () => {
      const owner = open();
      await verify((await signup(`grace@${id}.example`, owner)).id);
      const back = await through(open(), id, 'Grace Hopper');
      assert.equal(back.searchParams.get('error'), vouches ? null : 'account_not_linked');
      if (!vouches) {
        const linked = await through(owner, id, 'Grace Hopper', 'link-social');
        assert.equal(linked.searchParams.get('error'), 'unable_to_link_account');
      }
      assert.deepEqual(await ways(owner), vouches ? ['credential', id].sort() : ['credential']);
    });
  }

  test("google: an address it doesn't vouch for is one to confirm", async () => {
    const browser = open();
    await through(browser, 'google', 'Alan Turing');
    assert.equal((await browser.user())?.emailVerified, false);
  });

  test("github: the address its profile doesn't show", async () => {
    const browser = open();
    await through(browser, 'github', 'Alan Turing');
    const user = await browser.user();
    assert.match(user!.email, /^alan-turing@users\.noreply\./);
    assert.equal(user!.emailVerified, true);
  });

  test('apple: the relay address of a user who hides theirs', async () => {
    const browser = open();
    await through(browser, 'apple', 'Alan Turing');
    assert.match((await browser.user())!.email, /@privaterelay\.appleid\.com$/);
  });

  test('facebook: no address, no account', async () => {
    const browser = open();
    const back = await through(browser, 'facebook', 'Alan Turing');
    assert.equal(back.href, `${APP}/login?error=email_not_found`);
    assert.equal(await browser.user(), null);
  });

  test("Google's and Apple's own dialogs, on a phone: the tokens made for our clients only", async () => {
    const login = async (id: 'google' | 'apple', clientId: string) => {
      const idToken = { token: await dialogToken(id, clientId, `ada@${id}.example`) };
      return (await open().post('/api/auth/sign-in/social', { provider: id, idToken })).status;
    };
    // The website's, and the bundle id of the iPhone app.
    assert.deepEqual([await login('apple', 'com.example.web'), await login('apple', 'com.example.app')], [200, 200]);
    assert.equal(await login('google', 'google-client'), 200);
    assert.deepEqual([await login('apple', 'com.example.other'), await login('google', 'google-other')], [401, 401]);
  });
});

test('auth.require-verified-email: no session until the address is confirmed, by the provider or by our email', async () => {
  await withSettings({ 'auth.require-verified-email': 'true' }, async (open) => {
    const vouchedFor = open();
    await loginWith(vouchedFor, person());
    assert.equal((await vouchedFor.user())?.emailVerified, true);

    const someone = person({ email_verified: false });
    const browser = open();
    const refused = `${APP}/login?error=email_not_verified`;
    assert.equal((await loginWith(browser, someone)).href, refused);
    assert.ok(!browser.cookies.has('unobase_session'));
    // Each login sends another link, one a minute: the first may be too old.
    await db.owner`UPDATE ub.verifications SET created_at = created_at - interval '2 minutes'`;
    assert.equal((await loginWith(browser, someone)).href, refused);
    const emails = await emailsTo(someone.email!);
    assert.deepEqual(emails.map((e) => e.subject), ['Confirm your email address', 'Confirm your email address']);
    await browser.request('GET', /http\S+verify-email\S+/.exec(emails[1]!.text)![0]);
    assert.equal((await loginWith(browser, someone)).href, `${APP}/projects`);
    assert.equal((await browser.user())?.emailVerified, true);
  });
});

test('auth.password-login=false: no password anywhere; the providers still work', async () => {
  await withSettings({ 'auth.password-login': 'false' }, async (open) => {
    const browser = open();
    await loginWith(browser, person());
    for (const path of ['sign-up/email', 'sign-in/email', 'request-password-reset', 'reset-password', 'change-password']) {
      assert.equal((await browser.post(`/api/auth/${path}`)).status, 404, path);
    }
    const config = await (await browser.get('/api/auth/config')).json();
    assert.equal(config.password, false);
  });
});
