/**
 * Email verification and password reset (docs/auth/authentication.md) on a real server, PostgreSQL migrated by Flyway with
 * the demo's db/ folder. The links are read from the send_email jobs the backend queued (docs/features/email.md), so no mail
 * server is needed. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

const PASSWORD = 'correct-horse-battery';

let db: Database;
let server: RunningServer;
/** auth.require-verified-email=true */
let strict: RunningServer;

before(async () => {
  db = await startDatabase();
  server = await start({ env: db.env() });
  strict = await start({ env: { ...db.env(), 'auth.require-verified-email': 'true' } });
});

after(async () => {
  await server?.close();
  await strict?.close();
  await db?.stop();
});

type TestResponse = Omit<Response, 'json'> & { json(): Promise<any> };

/** A small HTTP client with a Bearer token. */
class Client {
  readonly target: RunningServer;
  readonly token: string | undefined;

  constructor(target: RunningServer, token?: string) {
    this.target = target;
    this.token = token;
  }

  async request(method: string, path: string, body?: unknown): Promise<TestResponse> {
    const headers: Record<string, string> = {};
    if (this.token) headers['Authorization'] = `Bearer ${this.token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(`http://localhost:${this.target.port}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    return response as TestResponse;
  }

  get = (path: string) => this.request('GET', path);
  post = (path: string, body?: unknown) => this.request('POST', path, body);
}

const uniqueEmail = () => `user-${randomUUID()}@example.com`;

async function signup(target = server): Promise<{ email: string; id: string; api: Client }> {
  const email = uniqueEmail();
  const response = await new Client(target).post('/auth/signup', { email, password: PASSWORD });
  assert.equal(response.status, 201);
  const body = await response.json();
  return { email, id: body.user.id, api: new Client(target, body.token) };
}

interface QueuedEmail {
  subject: string;
  text: string;
}

/** The emails queued for an address, oldest first. */
async function emailsTo(address: string): Promise<QueuedEmail[]> {
  const rows = await db.owner<{ payload: QueuedEmail }[]>`
    SELECT payload FROM ub.jobs WHERE kind = 'send_email' AND payload ->> 'to' = ${address} ORDER BY id`;
  return rows.map((r) => r.payload);
}

/** The token of the link in the last email to an address, and the link's page. */
async function lastLink(address: string): Promise<{ page: string; token: string }> {
  const emails = await emailsTo(address);
  const match = /http:\/\/localhost:10100(\/[a-z-]+)\?token=([A-Za-z0-9_-]+)/.exec(emails.at(-1)?.text ?? '');
  assert.ok(match, `a link in the last email to ${address}`);
  return { page: match[1]!, token: match[2]! };
}

/** Lets the next email of a kind go out now (at most one a minute per user). */
const allowNextEmail = (userId: string) =>
  db.owner`UPDATE ub.verifications SET created_at = now() - interval '2 minutes' WHERE value LIKE ${`%${userId}%`}`;

describe('email verification', () => {
  test('signup queues a verification email; the link confirms the address, once', async () => {
    const user = await signup();
    assert.equal((await (await user.api.get('/auth/me')).json()).emailVerified, false);
    const [email] = await emailsTo(user.email);
    assert.equal(email!.subject, 'Confirm your email address');
    const link = await lastLink(user.email);
    assert.equal(link.page, '/verify-email');

    // No login needed: the link may be opened on another device.
    const verified = await new Client(server).post('/auth/verify-email', { token: link.token });
    assert.equal(verified.status, 200);
    assert.deepEqual(await verified.json(), {
      id: user.id,
      email: user.email,
      emailVerified: true,
      name: '',
      image: null,
      roles: [],
      twoFactor: false,
    });
    assert.equal((await (await user.api.get('/auth/me')).json()).emailVerified, true);

    const again = await new Client(server).post('/auth/verify-email', { token: link.token });
    assert.equal(again.status, 400);
    assert.deepEqual(await again.json(), { error: 'invalid_token', message: 'This link is invalid or has expired' });
  });

  test('ub.email_verified() in SQL, for policies and functions', async () => {
    const user = await signup();
    const verified = () =>
      server.db.asUser(
        user.id,
        async (sql) => (await sql<{ v: boolean }[]>`SELECT ub.email_verified() AS v`)[0]!.v,
      );
    assert.equal(await verified(), false);
    await new Client(server).post('/auth/verify-email', { token: (await lastLink(user.email)).token });
    assert.equal(await verified(), true);
    assert.equal(
      (await server.db.asUser(null, (sql) => sql<{ v: boolean }[]>`SELECT ub.email_verified() AS v`))[0]!.v,
      false,
    );
  });

  test('invalid, missing and expired tokens; a link counts only for the address it was sent to', async () => {
    const anon = new Client(server);
    for (const body of [{ token: 'not-a-token' }, {}, { token: 42 }]) {
      const response = await anon.post('/auth/verify-email', body);
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error, 'invalid_token');
    }
    assert.equal((await (await anon.post('/auth/verify-email', '"x"')).json()).error, 'invalid_body');

    const expired = await signup();
    await db.owner`UPDATE ub.verifications SET expires_at = now() - interval '1 second' WHERE value LIKE ${`%${expired.id}%`}`;
    const late = await anon.post('/auth/verify-email', { token: (await lastLink(expired.email)).token });
    assert.equal((await late.json()).error, 'invalid_token');

    const moved = await signup();
    await db.owner`UPDATE ub.users SET email = ${uniqueEmail()} WHERE id = ${moved.id}`;
    const elsewhere = await anon.post('/auth/verify-email', { token: (await lastLink(moved.email)).token });
    assert.equal((await elsewhere.json()).error, 'invalid_token');
  });

  test('resending: at most one email a minute, not once verified, login required', async () => {
    const user = await signup();
    const soon = await user.api.post('/auth/resend-verification');
    assert.equal(soon.status, 429);
    assert.equal((await soon.json()).error, 'too_many_requests');

    await allowNextEmail(user.id);
    assert.equal((await user.api.post('/auth/resend-verification')).status, 204);
    assert.equal((await emailsTo(user.email)).length, 2);
    // Both links work until one is used.
    await new Client(server).post('/auth/verify-email', { token: (await lastLink(user.email)).token });

    const done = await user.api.post('/auth/resend-verification');
    assert.equal(done.status, 409);
    assert.equal((await done.json()).error, 'already_verified');
    assert.equal((await new Client(server).post('/auth/resend-verification')).status, 401);
  });
});

describe('password reset', () => {
  test('a reset link by email; the new password works, the old one and every session stop', async () => {
    const user = await signup();
    const anon = new Client(server);
    assert.equal((await anon.post('/auth/forgot-password', { email: ` ${user.email.toUpperCase()} ` })).status, 204);
    const emails = await emailsTo(user.email);
    assert.equal(emails.at(-1)!.subject, 'Reset your password');
    const link = await lastLink(user.email);
    assert.equal(link.page, '/reset-password');

    // A weak password is refused, and the link still works.
    const weak = await anon.post('/auth/reset-password', { token: link.token, password: 'short' });
    assert.equal((await weak.json()).error, 'weak_password');

    const reset = await anon.post('/auth/reset-password', { token: link.token, password: 'a-brand-new-password' });
    assert.equal(reset.status, 204);
    assert.equal((await user.api.get('/auth/me')).status, 401, 'sessions are logged out');
    assert.equal((await anon.post('/auth/login', { email: user.email, password: PASSWORD })).status, 401);
    const login = await anon.post('/auth/login', { email: user.email, password: 'a-brand-new-password' });
    assert.equal(login.status, 200);
    // The link proved the user reads this address.
    assert.equal((await login.json()).user.emailVerified, true);

    const again = await anon.post('/auth/reset-password', { token: link.token, password: 'another-password' });
    assert.equal((await again.json()).error, 'invalid_token');
  });

  test('the answer never tells whether an address has an account; one email a minute', async () => {
    const anon = new Client(server);
    const nobody = uniqueEmail();
    assert.equal((await anon.post('/auth/forgot-password', { email: nobody })).status, 204);
    assert.deepEqual(await emailsTo(nobody), []);

    const user = await signup();
    assert.equal((await anon.post('/auth/forgot-password', { email: user.email })).status, 204);
    assert.equal((await anon.post('/auth/forgot-password', { email: user.email })).status, 204);
    assert.equal((await emailsTo(user.email)).filter((e) => e.subject === 'Reset your password').length, 1);

    const invalid = await anon.post('/auth/forgot-password', { email: 'not an address' });
    assert.equal((await invalid.json()).error, 'invalid_email');
  });
});

describe("the project's email texts: ub.auth_email(kind, link, code)", () => {
  test('the hook replaces the texts of the kinds it answers; the others keep the defaults', async () => {
    await db.owner.unsafe(`
      CREATE FUNCTION ub.auth_email(kind text, link text, code text)
      RETURNS TABLE (subject text, body text, html text)
      LANGUAGE sql
      AS $$
          SELECT 'Welcome to Demo', 'Confirm here: ' || link, '<a href="' || link || '">Confirm</a>'
          WHERE kind = 'verification'
      $$`);
    try {
      const user = await signup();
      const [email] = (
        await db.owner<{ payload: QueuedEmail & { html: string } }[]>`
        SELECT payload FROM ub.jobs WHERE kind = 'send_email' AND payload ->> 'to' = ${user.email}`
      ).map((r) => r.payload);
      assert.equal(email!.subject, 'Welcome to Demo');
      assert.match(email!.text, /^Confirm here: http:\/\/localhost:10100\/verify-email\?token=/);
      assert.match(email!.html, /^<a href="http:\/\/localhost:10100\/verify-email\?token=/);
      // Still a working link.
      const link = await lastLink(user.email);
      assert.equal((await new Client(server).post('/auth/verify-email', { token: link.token })).status, 200);

      // No row for password_reset: the framework's text.
      await new Client(server).post('/auth/forgot-password', { email: user.email });
      assert.equal((await emailsTo(user.email)).at(-1)!.subject, 'Reset your password');
    } finally {
      await db.owner.unsafe('DROP FUNCTION ub.auth_email(text, text, text)');
    }
    // Without the hook: the defaults again.
    const other = await signup();
    assert.equal((await emailsTo(other.email))[0]!.subject, 'Confirm your email address');
  });
});

describe('auth.require-verified-email=true', () => {
  test('no session before the address is confirmed', async () => {
    const anon = new Client(strict);
    const email = uniqueEmail();
    const created = await anon.post('/auth/signup', { email, password: PASSWORD });
    assert.equal(created.status, 201);
    assert.equal(created.headers.get('set-cookie'), null);
    const body = await created.json();
    assert.deepEqual(Object.keys(body), ['user']);
    assert.equal(body.user.emailVerified, false);

    const refused = await anon.post('/auth/login', { email, password: PASSWORD });
    assert.equal(refused.status, 403);
    assert.equal((await refused.json()).error, 'email_not_verified');
    // A wrong password still says only that.
    assert.equal((await anon.post('/auth/login', { email, password: 'wrong-password' })).status, 401);

    await anon.post('/auth/verify-email', { token: (await lastLink(email)).token });
    const login = await anon.post('/auth/login', { email, password: PASSWORD });
    assert.equal(login.status, 200);
    assert.ok((await login.json()).token);
  });

  test('signing up again before confirming: a new link, for the password given with it; one a minute', async () => {
    const anon = new Client(strict);
    const email = uniqueEmail();
    await anon.post('/auth/signup', { email, password: PASSWORD });
    const again = await anon.post('/auth/signup', { email, password: 'another-password' });
    assert.equal(again.status, 201);
    assert.equal((await emailsTo(email)).length, 1);

    await db.owner`UPDATE ub.verifications SET created_at = now() - interval '2 minutes'`;
    assert.equal((await anon.post('/auth/signup', { email, password: 'another-password' })).status, 201);
    assert.equal((await emailsTo(email)).length, 2);
    assert.equal((await anon.post('/auth/verify-email', { token: (await lastLink(email)).token })).status, 200);
    // Whoever signed up first with this address didn't prove they read it: their password no longer counts.
    assert.equal((await anon.post('/auth/login', { email, password: PASSWORD })).status, 401);
    assert.equal((await anon.post('/auth/login', { email, password: 'another-password' })).status, 200);
  });

  test('a link left after the address is confirmed changes no password', async () => {
    const anon = new Client(strict);
    const email = uniqueEmail();
    await anon.post('/auth/signup', { email, password: PASSWORD });
    const first = (await lastLink(email)).token;
    await db.owner`UPDATE ub.verifications SET created_at = now() - interval '2 minutes'`;
    await anon.post('/auth/signup', { email, password: 'another-password' });
    const second = (await lastLink(email)).token;
    assert.equal((await anon.post('/auth/verify-email', { token: first })).status, 200);
    await anon.post('/auth/verify-email', { token: second });
    assert.equal((await anon.post('/auth/login', { email, password: PASSWORD })).status, 200);
    assert.equal((await anon.post('/auth/login', { email, password: 'another-password' })).status, 401);
  });

  test("signing up with a confirmed account's address: the same answer, and an email that says so", async () => {
    const anon = new Client(strict);
    const email = uniqueEmail();
    await anon.post('/auth/signup', { email, password: PASSWORD });
    await anon.post('/auth/verify-email', { token: (await lastLink(email)).token });

    const again = await anon.post('/auth/signup', { email, password: 'another-password' });
    assert.equal(again.status, 201);
    const { user } = await again.json();
    assert.deepEqual([user.email, user.emailVerified], [email, false]);
    await anon.post('/auth/signup', { email, password: 'another-password' });
    const emails = await emailsTo(email);
    assert.equal(emails.length, 2, 'one a minute');
    assert.equal(emails[1]!.subject, 'You already have an account');
    assert.match(emails[1]!.text, /http:\/\/localhost:10100\/login/);
  });
});
