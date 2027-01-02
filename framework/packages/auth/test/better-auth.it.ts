/**
 * Better Auth's own endpoints, called by its own client (docs/auth/better-auth.md), with what Unobase adds: the emails sent from
 * SQL, one a minute, links back to the frontend, roles, and the rules on the second step. On a real server and PostgreSQL
 * migrated by Flyway with the demo's db/ folder. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

import { aMinuteLater as later, Device, emailsTo as queued, enableTwoFactor } from './device.ts';
import { totp } from './totp.ts';

const PASSWORD = 'correct-horse-battery';
const NEW_PASSWORD = 'another-horse-battery';
const APP = 'https://app.example.com';

let db: Database;
let server: RunningServer;
/** auth.require-verified-email=true */
let strict: RunningServer;

before(async () => {
  db = await startDatabase();
  const env = {
    ...db.env(),
    'frontends.web.url': APP,
    'auth.two-factor.enabled': 'true',
    'auth.two-factor.issuer': 'localhost',
    'auth.email-login.enabled': 'true',
    'auth.email-login.signup': 'true',
  };
  server = await start({ env });
  strict = await start({ env: { ...env, 'auth.require-verified-email': 'true' } });
});

after(async () => {
  await server?.close();
  await strict?.close();
  await db?.stop();
});

const device = (target = server, agent?: string) => new Device(`http://localhost:${target.port}`, APP, agent);
const uniqueEmail = () => `user-${randomUUID()}@example.com`;

async function newUser(name = 'Ada'): Promise<{ id: string; email: string; browser: Device }> {
  const browser = device();
  const email = uniqueEmail();
  const { data, error } = await browser.auth.signUp.email({ email, password: PASSWORD, name });
  assert.equal(error, null);
  return { id: data!.user.id, email, browser };
}

const emailsTo = (address: string) => queued(db, address);
const subjects = async (address: string) => (await emailsTo(address)).map((email) => email.subject);
const linkIn = (text: string) => /https?:\/\/\S+/.exec(text)![0];
async function lastLink(address: string, subject: string): Promise<string> {
  const email = (await emailsTo(address)).findLast((e) => e.subject === subject);
  assert.ok(email, `an email "${subject}" to ${address}`);
  return linkIn(email.text);
}
/** Opens an email's link, which is the backend's: where it sends the browser. */
async function open(browser: Device, link: string): Promise<string> {
  assert.ok(link.startsWith(browser.base) || link.startsWith('http://localhost'), link);
  const url = new URL(link);
  const response = await browser.fetch(url.pathname + url.search);
  assert.equal(response.status, 302, await response.text());
  return response.headers.get('location')!;
}
const aMinuteLater = () => later(db);
const verified = async (id: string) =>
  (await db.owner`SELECT email_verified FROM ub.users WHERE id = ${id}`)[0]!['email_verified'];

describe('sign up, sign in, sign out', () => {
  test('a session in a cookie, for Better Auth and for SQL; the roles with the user', async () => {
    const { id, email, browser } = await newUser();
    await db.owner`SELECT ub.grant_role(${id}, 'editor')`;
    const { data } = await browser.auth.getSession();
    assert.deepEqual(
      { ...data!.user, createdAt: 0, updatedAt: 0 },
      {
        id, email, name: 'Ada', image: null, emailVerified: false, twoFactorEnabled: false, locale: null,
        role: 'editor,user', roles: ['editor', 'user'], banned: false, banReason: null, banExpires: null, createdAt: 0, updatedAt: 0,
      },
    );
    assert.equal((await browser.post('/api/rpc/list_my_projects')).status, 200);

    await browser.auth.signOut();
    assert.equal((await browser.auth.getSession()).data, null);
    assert.equal((await browser.post('/api/rpc/list_my_projects')).status, 401);

    const wrong = await browser.auth.signIn.email({ email, password: 'not-the-password' });
    assert.deepEqual([wrong.error?.status, wrong.error?.code], [401, 'INVALID_EMAIL_OR_PASSWORD']);
    assert.equal((await browser.auth.signIn.email({ email, password: PASSWORD })).data?.user.id, id);
    assert.equal((await browser.post('/api/rpc/list_my_projects')).status, 200);
  });

  test("without cookies: the signed token of the answer's header as a Bearer token; those a page can read open nothing", async () => {
    const { email, browser } = await newUser();
    const login = await device().post('/api/auth/sign-in/email', { email, password: PASSWORD });
    const call = (token: string, method = 'POST', path = '/api/rpc/list_my_projects') =>
      fetch(`http://localhost:${server.port}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        ...(method === 'POST' && { body: '{}' }),
      });
    assert.equal((await call(login.headers.get('set-auth-token')!)).status, 200);
    // The session cookie is HttpOnly so that a script in the page can't take the session: nor with these.
    const readable = [
      ((await login.json()) as { token: string }).token,
      (await browser.auth.getSession()).data!.session.token,
      ...(await browser.auth.listSessions()).data!.map((session) => session.token),
    ];
    for (const token of readable) {
      assert.equal((await call(token)).status, 401);
      assert.equal(await (await call(token, 'GET', '/api/auth/get-session')).json(), null);
    }
  });

  test("Unobase's own copies of these endpoints are gone", async () => {
    const { browser } = await newUser();
    for (const path of ['login', 'signup', 'logout', 'forgot-password', 'two-factor/setup', 'delete-account', 'email-login']) {
      assert.equal((await browser.post(`/api/auth/${path}`)).status, 404, path);
    }
    assert.equal((await browser.fetch('/api/auth/me')).status, 404);
  });

  test("Better Auth's endpoints that would send a login code for something else: not served", async () => {
    const { email, browser } = await newUser();
    for (const path of ['email-otp/request-password-reset', 'email-otp/verify-email', 'forget-password/email-otp']) {
      assert.equal((await browser.post(`/api/auth/${path}`, { email })).status, 404, path);
    }
    const other = await browser.auth.emailOtp.sendVerificationOtp({ email, type: 'forget-password' });
    assert.equal(other.error?.code, 'OTP_TYPE_NOT_SUPPORTED');
    assert.deepEqual(await subjects(email), ['Confirm your email address']);
  });

  test("another site's page can't log a visitor in, nor act for them", async () => {
    const { email, browser } = await newUser();
    const evil = new Device(browser.base, 'https://evil.example');
    assert.equal((await evil.auth.signIn.email({ email, password: PASSWORD })).error?.status, 403);
    for (const [name, value] of browser.cookies) evil.cookies.set(name, value);
    assert.equal((await evil.auth.updateUser({ name: 'Eve' })).error?.status, 403);
  });
});

describe('emails', () => {
  test('the verification link confirms the address, and goes back to the frontend', async () => {
    const { id, email, browser } = await newUser();
    assert.deepEqual(await subjects(email), ['Confirm your email address']);
    assert.equal(await open(device(), await lastLink(email, 'Confirm your email address')), `${APP}/`);
    assert.equal(await verified(id), true);
    assert.equal((await browser.auth.getSession()).data?.user.emailVerified, true);
  });

  test('another one on request, one a minute; back to the page asked for', async () => {
    const { email, browser } = await newUser();
    await browser.auth.sendVerificationEmail({ email, callbackURL: '/welcome' });
    assert.equal((await subjects(email)).length, 1);
    await aMinuteLater();
    await browser.auth.sendVerificationEmail({ email, callbackURL: '/welcome' });
    assert.equal((await subjects(email)).length, 2);
    assert.equal(await open(browser, await lastLink(email, 'Confirm your email address')), `${APP}/welcome`);
  });

  test('a forgotten password: the link leads to the frontend with a token; every session ends', async () => {
    const { email, browser } = await newUser();
    const visitor = device();
    await visitor.auth.requestPasswordReset({ email, redirectTo: `${APP}/api/auth/reset-password` });
    await visitor.auth.requestPasswordReset({ email, redirectTo: `${APP}/api/auth/reset-password` });
    assert.equal((await subjects(email)).filter((s) => s === 'Reset your password').length, 1);
    const page = new URL(await open(visitor, await lastLink(email, 'Reset your password')));
    assert.equal(page.origin + page.pathname, `${APP}/api/auth/reset-password`);
    const token = page.searchParams.get('token')!;
    assert.equal((await visitor.auth.resetPassword({ token, newPassword: NEW_PASSWORD })).error, null);
    assert.equal((await visitor.auth.resetPassword({ token, newPassword: PASSWORD })).error?.code, 'INVALID_TOKEN');
    assert.equal((await browser.post('/api/rpc/list_my_projects')).status, 401);
    assert.equal((await visitor.auth.signIn.email({ email, password: NEW_PASSWORD })).error, null);
    assert.equal((await subjects(email)).at(-1), 'Your password was changed');
    // An address without an account: the same answer, no email.
    const nobody = uniqueEmail();
    assert.equal((await visitor.auth.requestPasswordReset({ email: nobody })).error, null);
    assert.deepEqual(await emailsTo(nobody), []);
  });

  test('a user whose login provider gave no address: nothing is sent to the made-up one, and they give theirs', async () => {
    const { id, browser } = await newUser();
    const madeUp = `${id}@tiktok.placeholder.invalid`;
    await db.owner`UPDATE ub.users SET email = ${madeUp} WHERE id = ${id}`;
    await aMinuteLater();
    await browser.auth.sendVerificationEmail({ email: madeUp });
    const email = uniqueEmail();
    assert.equal((await browser.auth.changeEmail({ newEmail: email })).error, null);
    await open(browser, await lastLink(email, 'Confirm your email address'));
    const { user } = (await browser.auth.getSession()).data!;
    assert.deepEqual([user.email, user.emailVerified], [email, true]);
    assert.deepEqual(await emailsTo(madeUp), []);
  });

  test("the project's texts: ub.auth_email(kind, link, details) answers for the kinds it wants", async () => {
    await db.owner.unsafe(`
      CREATE FUNCTION ub.auth_email(kind text, link text, details jsonb)
      RETURNS TABLE (subject text, body text, html text)
      LANGUAGE sql
      AS $$
          SELECT 'Welcome to Demo', 'Confirm here: ' || link, '<a href="' || link || '">Confirm</a>'
          WHERE kind = 'verification'
      $$`);
    try {
      const { email } = await newUser();
      const [sent] = await emailsTo(email);
      assert.equal(sent!.subject, 'Welcome to Demo');
      assert.match(sent!.html!, /^<a href="http/);
      assert.equal(await open(device(), linkIn(sent!.text)), `${APP}/`);
      // No row for password_reset: the framework's text.
      await device().auth.requestPasswordReset({ email });
      assert.equal((await subjects(email)).at(-1), 'Reset your password');
    } finally {
      await db.owner.unsafe('DROP FUNCTION ub.auth_email(text, text, jsonb)');
    }
  });

  test('a mistake in ub.auth_email: the default text is sent, the log says so, and what was done is answered as done', async (t) => {
    const { id, email, browser } = await newUser();
    await db.owner.unsafe(`
      CREATE FUNCTION ub.auth_email(kind text, link text, details jsonb)
      RETURNS TABLE (subject text, body text, html text)
      LANGUAGE sql
      AS $$ SELECT 'No body', NULL, NULL $$`);
    const log = t.mock.method(console, 'log', () => {});
    try {
      assert.equal((await browser.auth.changePassword({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD })).error, null);
      assert.equal((await browser.auth.deleteUser({ password: NEW_PASSWORD })).error, null);
    } finally {
      await db.owner.unsafe('DROP FUNCTION ub.auth_email(text, text, jsonb)');
    }
    assert.equal((await db.owner`SELECT 1 FROM ub.users WHERE id = ${id}`).length, 0);
    assert.deepEqual((await subjects(email)).slice(-2), ['Your password was changed', 'Your account was deleted']);
    const said = log.mock.calls.map((call) => String((call.arguments[0] as { message?: string } | undefined)?.message));
    assert.ok(said.some((line) => /ub\.auth_email.*password_changed.*An email needs a text body/.test(line)), said.join('\n'));
  });

  test('ub.email_verified() in SQL, for policies and functions', async () => {
    const { id } = await newUser();
    const inSql = (user: string | null) =>
      server.db.asUser(user, async (sql) => (await sql<{ v: boolean }[]>`SELECT ub.email_verified() AS v`)[0]!.v);
    assert.equal(await inSql(id), false);
    await db.owner`UPDATE ub.users SET email_verified = true WHERE id = ${id}`;
    assert.deepEqual([await inSql(id), await inSql(null)], [true, false]);
  });

  test('the page of the reset link, when none is asked: /reset-password', async () => {
    const { email } = await newUser();
    await device().auth.requestPasswordReset({ email });
    assert.match(await open(device(), await lastLink(email, 'Reset your password')), /^https:\/\/app\.example\.com\/reset-password\?token=/);
  });
});

describe('auth.require-verified-email', () => {
  test('no session before the address is confirmed', async () => {
    const browser = device(strict);
    const email = uniqueEmail();
    const signedUp = await browser.auth.signUp.email({ email, password: PASSWORD, name: '' });
    assert.equal(signedUp.data?.token, null);
    assert.equal((await browser.auth.signIn.email({ email, password: PASSWORD })).error?.code, 'EMAIL_NOT_VERIFIED');
    await open(browser, await lastLink(email, 'Confirm your email address'));
    assert.equal((await browser.auth.signIn.email({ email, password: PASSWORD })).error, null);
  });

  test("an address already used: the same answer, and its owner's email says so", async () => {
    const { id, email } = await newUser();
    await db.owner`UPDATE ub.users SET email_verified = true WHERE id = ${id}`;
    const again = await device(strict).auth.signUp.email({ email, password: NEW_PASSWORD, name: 'Eve' });
    assert.deepEqual([again.error, again.data?.token], [null, null]);
    assert.notEqual(again.data?.user.id, id);
    assert.equal((await subjects(email)).at(-1), 'You already have an account');
  });

  const MY_PASSWORD = 'my-own-horse-battery';
  const signUp = (email: string, password: string) => device(strict).auth.signUp.email({ email, password, name: '' });

  for (const [when, signUps] of Object.entries({
    'someone, then the owner within the minute: one link': async (email: string) => {
      await signUp(email, PASSWORD);
      await signUp(email, NEW_PASSWORD);
    },
    'the owner, then someone: the last link is theirs': async (email: string) => {
      await signUp(email, NEW_PASSWORD);
      await aMinuteLater();
      await signUp(email, PASSWORD);
    },
    'then another link, which anyone can ask for': async (email: string) => {
      await signUp(email, PASSWORD);
      await aMinuteLater();
      await signUp(email, NEW_PASSWORD);
      await aMinuteLater();
      await device(strict).auth.sendVerificationEmail({ email });
    },
  })) {
    test(`signed up twice before it is confirmed (${when}): neither password is kept, the link's page chooses one`, async () => {
      const email = uniqueEmail();
      await signUps(email);
      const [user] = await db.owner<{ id: string }[]>`SELECT id FROM ub.users WHERE email = ${email}`;
      // A login provider's, linked by whoever came first.
      await db.owner`INSERT INTO ub.accounts (user_id, provider_id, account_id, updated_at) VALUES (${user!.id}, 'github', ${email}, now())`;
      const browser = device(strict);
      const link = await lastLink(email, 'Confirm your email address');
      const ways = async () =>
        (await db.owner`SELECT provider_id FROM ub.accounts WHERE user_id = ${user!.id} ORDER BY 1`).map((way) => way['provider_id']);
      // Opened by a mail scanner first: it changes nothing, and the owner's click works.
      await open(browser, link);
      assert.equal(await verified(user!.id), false);
      assert.deepEqual(await ways(), ['credential', 'github']);
      const page = new URL(await open(browser, link));
      assert.equal(page.origin + page.pathname, `${APP}/reset-password`);
      for (const password of [PASSWORD, NEW_PASSWORD]) {
        assert.equal((await browser.auth.signIn.email({ email, password })).error?.status, 401);
      }
      const chosen = await browser.auth.resetPassword({ token: page.searchParams.get('token')!, newPassword: MY_PASSWORD });
      assert.equal(chosen.error, null);
      assert.equal((await browser.auth.signIn.email({ email, password: MY_PASSWORD })).error, null);
      assert.equal(await verified(user!.id), true);
      assert.deepEqual(await ways(), ['credential']);
    });
  }

  test('signed up twice with the same password: the same person, whose link confirms the address', async () => {
    const email = uniqueEmail();
    await signUp(email, PASSWORD);
    await aMinuteLater();
    await signUp(email, PASSWORD);
    assert.equal((await subjects(email)).length, 2);
    const browser = device(strict);
    assert.equal(await open(browser, await lastLink(email, 'Confirm your email address')), `${APP}/`);
    assert.equal((await browser.auth.signIn.email({ email, password: PASSWORD })).error, null);
  });
});

describe('the account', () => {
  test('a new password: an email, and the other devices logged out when asked', async () => {
    const { email, browser } = await newUser();
    const phone = device();
    await phone.auth.signIn.email({ email, password: PASSWORD });
    const wrong = await browser.auth.changePassword({ currentPassword: 'wrong-password', newPassword: NEW_PASSWORD });
    assert.equal(wrong.error?.code, 'INVALID_PASSWORD');
    assert.ok(!(await subjects(email)).includes('Your password was changed'));
    await browser.auth.changePassword({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD, revokeOtherSessions: true });
    assert.equal((await subjects(email)).at(-1), 'Your password was changed');
    assert.equal((await phone.auth.getSession()).data, null);
    assert.equal((await browser.post('/api/rpc/list_my_projects')).status, 200);
  });

  test('a new address: allowed from the old one, then confirmed from the new one', async () => {
    const { id, email, browser } = await newUser();
    await db.owner`UPDATE ub.users SET email_verified = true WHERE id = ${id}`;
    const newEmail = uniqueEmail();
    assert.equal((await browser.auth.changeEmail({ newEmail, callbackURL: '/settings' })).error, null);
    assert.deepEqual(await emailsTo(newEmail), []);
    assert.equal(await open(browser, await lastLink(email, 'Change your email address')), `${APP}/settings`);
    assert.equal((await browser.auth.getSession()).data?.user.email, email);
    assert.match((await emailsTo(newEmail))[0]!.text, /If you didn't ask for it, you can ignore this email\.$/);
    assert.equal(await open(browser, await lastLink(newEmail, 'Confirm your email address')), `${APP}/settings`);
    assert.equal((await browser.auth.getSession()).data?.user.email, newEmail);
  });

  test('a new address with a typo, corrected at once: an email for each address, one a minute', async () => {
    const { id, email, browser } = await newUser();
    await db.owner`UPDATE ub.users SET email_verified = true WHERE id = ${id}`;
    const [typo, newEmail] = [uniqueEmail(), uniqueEmail()];
    for (const address of [typo, newEmail, newEmail]) {
      assert.equal((await browser.auth.changeEmail({ newEmail: address })).error, null);
    }
    const asked = (await emailsTo(email)).filter(({ subject }) => subject === 'Change your email address');
    assert.deepEqual(asked.map(({ text }) => /account to (\S+),/.exec(text)![1]), [typo, newEmail]);
    await open(browser, linkIn(asked[1]!.text));
    await open(browser, await lastLink(newEmail, 'Confirm your email address'));
    assert.equal((await browser.auth.getSession()).data?.user.email, newEmail);
  });

  test('where I am logged in, and logging a device out', async () => {
    const { email, browser } = await newUser();
    const phone = device(server, 'Phone');
    await phone.auth.signIn.email({ email, password: PASSWORD });
    const { data } = await browser.auth.listSessions();
    assert.deepEqual(data!.map((s) => s.userAgent).sort(), ['Phone', 'test']);
    await browser.auth.revokeSession({ token: data!.find((s) => s.userAgent === 'Phone')!.token });
    assert.equal((await phone.auth.getSession()).data, null);
  });

  test('deleting it: with the password; refused while the project keeps rows of the user', async () => {
    const { id, email, browser } = await newUser();
    assert.equal((await browser.auth.deleteUser({ password: 'wrong-password' })).error?.code, 'INVALID_PASSWORD');
    // Refused at once, or only when the transaction ends.
    for (const rule of ['', 'ON DELETE RESTRICT', 'DEFERRABLE INITIALLY DEFERRED']) {
      await db.owner.unsafe(`CREATE TABLE public.invoices (user_id uuid NOT NULL REFERENCES ub.users (id) ${rule})`);
      await db.owner`INSERT INTO public.invoices VALUES (${id})`;
      const kept = await browser.auth.deleteUser({ password: PASSWORD });
      assert.deepEqual([kept.error?.status, kept.error?.code], [409, 'ACCOUNT_IN_USE'], rule);
      assert.equal((await browser.post('/api/rpc/list_my_projects')).status, 200, 'still logged in');
      assert.equal((await device(server).auth.signIn.email({ email, password: PASSWORD })).error, null, 'and can log in');
      await db.owner`DROP TABLE public.invoices`;
    }
    const form = new FormData();
    form.append('file', new Blob(['hello'], { type: 'text/plain' }), 'hello.txt');
    assert.equal((await browser.fetch('/api/storage/files', { method: 'POST', body: form })).status, 201);
    const [file] = await db.owner<{ path: string }[]>`SELECT path FROM ub.files WHERE owner_id = ${id}`;
    assert.ok(await server.storage.get(file!.path));

    assert.equal((await browser.auth.deleteUser({ password: PASSWORD })).error, null);
    await contentGone(file!.path);
    assert.equal((await browser.post('/api/rpc/list_my_projects')).status, 401);
    assert.equal((await db.owner`SELECT 1 FROM ub.users WHERE id = ${id}`).length, 0);
    assert.equal((await subjects(email)).at(-1), 'Your account was deleted');
  });
});

/** Waits until a file's content is removed: just after its row. */
async function contentGone(path: string): Promise<void> {
  const end = Date.now() + 5000;
  for (;;) {
    const content = await server.storage.get(path).catch(() => null);
    if (!content) return;
    await content.cancel();
    if (Date.now() > end) throw new Error(`The content of ${path} is still in the storage`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('two-factor', () => {
  async function withTwoFactor() {
    const user = await newUser();
    return { ...user, ...(await enableTwoFactor(db, user.browser, PASSWORD)) };
  }
  const passed = async (browser: Device) =>
    ((await browser.auth.getSession()).data?.session as { twoFactor?: boolean } | undefined)?.twoFactor;

  test('on: an email; a password login then waits for a code, which works once', async () => {
    const { email, browser, secret } = await withTwoFactor();
    assert.equal((await subjects(email)).at(-1), 'Two-factor authentication is on');
    assert.equal(await passed(browser), true);
    const phone = device();
    const first = await phone.auth.signIn.email({ email, password: PASSWORD });
    assert.equal((first.data as { twoFactorRedirect?: boolean }).twoFactorRedirect, true);
    assert.equal((await phone.auth.getSession()).data, null);
    const code = totp(secret);
    assert.equal((await phone.auth.twoFactor.verifyTotp({ code })).error, null);
    assert.equal(await passed(phone), true);
    // Seen over the shoulder: the same code doesn't open a second one.
    const thief = device();
    await thief.auth.signIn.email({ email, password: PASSWORD });
    assert.equal((await thief.auth.twoFactor.verifyTotp({ code })).error?.code, 'INVALID_CODE');
    assert.equal((await thief.auth.getSession()).data, null);
  });

  test('a recovery code: once, and an email says how many are left', async () => {
    const { email, backupCodes } = await withTwoFactor();
    const phone = device();
    await phone.auth.signIn.email({ email, password: PASSWORD });
    assert.equal((await phone.auth.twoFactor.verifyBackupCode({ code: backupCodes[0]! })).error, null);
    assert.match((await emailsTo(email)).at(-1)!.text, /You have 9 left/);
  });

  test('a login by an emailed code asks for it too', async () => {
    const { id, email, secret } = await withTwoFactor();
    await db.owner`UPDATE ub.users SET email_verified = true WHERE id = ${id}`;
    const phone = device();
    await phone.auth.emailOtp.sendVerificationOtp({ email, type: 'sign-in' });
    const otp = /\b\d{6}\b/.exec((await emailsTo(email)).at(-1)!.text)![0];
    const first = await phone.auth.signIn.emailOtp({ email, otp });
    assert.equal((first.data as unknown as { twoFactorRedirect?: boolean }).twoFactorRedirect, true);
    assert.equal((await phone.auth.getSession()).data, null);
    assert.equal((await phone.auth.twoFactor.verifyTotp({ code: totp(secret) })).error, null);
    assert.equal((await phone.auth.getSession()).data?.user.id, id);
  });

  test('off: with the password, and an email', async () => {
    const { email, browser } = await withTwoFactor();
    assert.equal((await browser.auth.twoFactor.disable({ password: 'wrong-password' })).error?.code, 'INVALID_PASSWORD');
    assert.equal((await browser.auth.twoFactor.disable({ password: PASSWORD })).error, null);
    assert.equal((await subjects(email)).at(-1), 'Two-factor authentication is off');
  });
});

test('a login code by email: a new account; one email a minute, whose code keeps working', async () => {
  const browser = device();
  const email = uniqueEmail();
  await browser.auth.emailOtp.sendVerificationOtp({ email, type: 'sign-in' });
  await browser.auth.emailOtp.sendVerificationOtp({ email, type: 'sign-in' });
  assert.deepEqual(await subjects(email), ['Your login code']);
  const otp = /\b\d{6}\b/.exec((await emailsTo(email))[0]!.text)![0];
  assert.equal((await browser.auth.signIn.emailOtp({ email, otp })).error, null);
  assert.equal((await browser.auth.getSession()).data?.user.emailVerified, true);
});
