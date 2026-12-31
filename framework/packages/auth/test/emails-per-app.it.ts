/**
 * A shop and its dashboard on one backend (docs/features/email.md, "An email per app"): the app says its name, and what its
 * users ask for is its own, link included. Asked by both clients, as an app has them. On a real server and PostgreSQL
 * migrated by Flyway. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';

// The compiled package, as apps have it (`build` first).
import { createClient, loadConfig } from '@unobase/client';
import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';
import { createAuthClient } from 'better-auth/client';
import { adminClient, emailOTPClient } from 'better-auth/client/plugins';

import { aMinuteLater } from './device.ts';

const PASSWORD = 'correct-horse-battery';
const SHOP = 'https://shop.example.com';
const DASHBOARD = 'https://admin.example.com';

let db: Database;
let server: RunningServer;
/** One server for the pages and the API. */
let alone: RunningServer;

before(async () => {
  db = await startDatabase();
  const env = {
    ...db.env(),
    'auth.email-login.enabled': 'true',
    'auth.email-login.signup': 'true',
    'auth.require-verified-email': 'true',
  };
  const { 'main-frontend': _main, 'frontends.web.url': _web, ...one } = env as Record<string, string>;
  [server, alone] = await Promise.all([
    // The main one isn't the first.
    start({ env: { 'frontends.dashboard.url': DASHBOARD, ...env, 'frontends.web.url': SHOP } }),
    start({ env: { ...one, url: SHOP } }),
  ]);
});

after(async () => {
  await Promise.all([server?.close(), alone?.close()]);
  await db?.stop();
});

/** An app's client, from its config.json (unobase frontend-config): with its name, or without. */
async function client(app?: string, target = server) {
  const file = Response.json({ app, backendUrl: `http://localhost:${target.port}` });
  const { authOptions } = createClient(await loadConfig('config.json', async () => file));
  return createAuthClient({ ...authOptions, plugins: [emailOTPClient(), adminClient()] });
}
const address = () => `user-${randomUUID()}@example.com`;

interface Sent {
  subject: string;
  /** The link's address, and the page it goes to afterwards. */
  link: URL;
  page: string | null;
  app: string | undefined;
}
const emailsTo = async (to: string): Promise<Sent[]> =>
  (await db.owner<{ payload: { subject: string; auth: { link: string; app?: string } } }[]>`
    SELECT payload FROM ub.jobs WHERE payload ->> 'to' = ${to} ORDER BY id`).map(({ payload: { subject, auth } }) => {
    const link = new URL(auth.link);
    return { subject, link, page: link.searchParams.get('callbackURL'), app: auth.app };
  });
const last = async (to: string) => (await emailsTo(to)).at(-1)!;
/** Opens a link of the backend: where it sends the browser. */
async function open({ link }: Sent): Promise<string | null> {
  const response = await fetch(`http://localhost:${server.port}${link.pathname}${link.search}`, { redirect: 'manual' });
  return response.headers.get('location');
}

for (const [name, app, url] of [
  ['the dashboard', 'dashboard', DASHBOARD],
  ['the shop', 'web', SHOP],
  ['an app that gives no name: the main one', undefined, SHOP],
] as const) {
  test(`what a user asks for from ${name}`, async () => {
    const auth = await client(app);
    const named = app ?? 'web';
    const email = address();
    assert.equal((await auth.signUp.email({ email, password: PASSWORD, name: '' })).error, null);
    const verification = await last(email);
    assert.deepEqual([verification.subject, verification.page, verification.app], ['Confirm your email address', `${url}/`, named]);

    // A login before it is confirmed sends another link: to the page it names, or to the app's first one.
    for (const [callbackURL, page] of [['/projects', '/projects'], [undefined, '/']]) {
      await aMinuteLater(db);
      assert.equal((await auth.signIn.email({ email, password: PASSWORD, callbackURL })).error!.code, 'EMAIL_NOT_VERIFIED');
      const resent = await last(email);
      assert.deepEqual([resent.subject, resent.page, resent.app], ['Confirm your email address', `${url}${page}`, named]);
    }
    assert.equal((await emailsTo(email)).length, 3);
    assert.equal(await open(await last(email)), `${url}/`);

    // Their address again: they have an account.
    assert.equal((await auth.signUp.email({ email, password: PASSWORD, name: '' })).error, null);
    const exists = await last(email);
    assert.deepEqual([exists.subject, exists.link.href, exists.app], ['You already have an account', `${url}/login`, named]);

    assert.equal((await auth.requestPasswordReset({ email })).error, null);
    const reset = await last(email);
    assert.deepEqual([reset.subject, reset.page, reset.app], ['Reset your password', `${url}/reset-password`, named]);
    // Its own page, or another app's by its full address.
    await aMinuteLater(db);
    assert.equal((await auth.requestPasswordReset({ email, redirectTo: '/new-password' })).error, null);
    assert.equal((await last(email)).page, `${url}/new-password`);
    await aMinuteLater(db);
    assert.equal((await auth.requestPasswordReset({ email, redirectTo: `${SHOP}/new-password` })).error, null);
    assert.equal((await last(email)).page, `${SHOP}/new-password`);

    assert.equal((await auth.emailOtp.sendVerificationOtp({ email, type: 'sign-in' })).error, null);
    const code = await last(email);
    assert.deepEqual([code.subject, `${code.link.origin}${code.link.pathname}`, code.app], ['Your login code', `${url}/email-login`, named]);

    // Another address: the link at the first one, then the new one's, which the first link's page sends.
    assert.equal((await auth.signIn.email({ email, password: PASSWORD })).error, null);
    const next = address();
    assert.equal((await auth.changeEmail({ newEmail: next, callbackURL: '/account' })).error, null);
    const change = await last(email);
    assert.deepEqual([change.subject, change.page, change.app], ['Change your email address', `${url}/account`, named]);
    assert.equal(await open(change), `${url}/account`);
    const confirm = await last(next);
    assert.deepEqual([confirm.subject, confirm.page, confirm.app], ['Confirm your email address', `${url}/account`, named]);

    // A notice is everyone's: no app, and the main one's address.
    assert.equal((await auth.changePassword({ currentPassword: PASSWORD, newPassword: 'another-horse-battery' })).error, null);
    const notice = await last(email);
    assert.deepEqual([notice.subject, notice.link.origin, notice.app], ['Your password was changed', SHOP, undefined]);
  });
}

test('direct backend calls keep the app of each call, even without an HTTP request', async () => {
  const api = server.auth!.betterAuth.api;
  const dashboard = address();
  const shop = address();
  const ask = async (email: string, headers?: Headers) => {
    await api.signUpEmail({ headers, body: { email, password: PASSWORD, name: '' } });
    await api.requestPasswordReset({ headers, body: { email } });
  };
  await Promise.all([ask(dashboard, new Headers({ 'Unobase-App': 'dashboard' })), ask(shop)]);
  for (const [email, name, url] of [[dashboard, 'dashboard', DASHBOARD], [shop, 'web', SHOP]]) {
    assert.deepEqual((await emailsTo(email)).map(({ app, page }) => [app, page]), [
      [name, `${url}/`],
      [name, `${url}/reset-password`],
    ]);
  }
});

test("a second signup with another password: the link of the first email opens the app's page that chooses one", async () => {
  const auth = await client('dashboard');
  const email = address();
  await auth.signUp.email({ email, password: PASSWORD, name: '' });
  await aMinuteLater(db);
  await auth.signUp.email({ email, password: 'another-horse-battery', name: '' });
  const again = await last(email);
  assert.deepEqual([again.subject, again.page, again.app], ['Confirm your email address', `${DASHBOARD}/`, 'dashboard']);
  assert.match((await open(again))!, new RegExp(`^${RegExp.escape(`${DASHBOARD}/reset-password?token=`)}`));
});

test("a name that isn't a frontend's is refused, and nothing is sent", async () => {
  const email = address();
  for (const name of ['dashbord', 'api', 'constructor']) {
    const { error } = await (await client(name)).requestPasswordReset({ email });
    assert.deepEqual([error!.status, error!.code], [400, 'UNKNOWN_APP'], name);
    assert.match(error!.message!, new RegExp(name));
  }
  const { error } = await (await client('dashbord')).signUp.email({ email, password: PASSWORD, name: '' });
  assert.equal(error!.code, 'UNKNOWN_APP');
  assert.deepEqual(await emailsTo(email), []);
  // One server for the pages and the API: there is nothing to choose, whatever its name.
  assert.equal((await (await client('web', alone)).signUp.email({ email, password: PASSWORD, name: '' })).error, null);
  const { page, app } = await last(email);
  assert.deepEqual([page, app], [`${SHOP}/`, undefined]);
  await aMinuteLater(db);
  assert.equal((await (await client('web', alone)).signIn.email({ email, password: PASSWORD })).error!.code, 'EMAIL_NOT_VERIFIED');
  assert.deepEqual((await emailsTo(email)).map((sent) => sent.page), [`${SHOP}/`, `${SHOP}/`]);
});
