/**
 * Email login (docs/auth/passwordless.md): a code by email, with a link to the frontend's /email-login page, on a real
 * server and PostgreSQL migrated by Flyway with the demo's db/ folder. The codes are read from the send_email jobs the
 * backend queued (docs/features/email.md). Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

const PASSWORD = 'correct-horse-battery';

let db: Database;
let server: RunningServer;
/** auth.email-login.signup=false */
let noSignup: RunningServer;
/** Email login off (the default). */
let off: RunningServer;

before(async () => {
  db = await startDatabase();
  server = await start({
    env: { ...db.env(), 'auth.email-login.enabled': 'true', 'auth.email-login.signup': 'true' },
  });
  noSignup = await start({
    env: { ...db.env(), 'auth.email-login.enabled': 'true', 'auth.email-login.signup': 'false' },
  });
  off = await start({ env: db.env() });
});

after(async () => {
  await server?.close();
  await noSignup?.close();
  await off?.close();
  await db?.stop();
});

type TestResponse = Omit<Response, 'json'> & { json(): Promise<any> };

function call(target: RunningServer, path: string, body?: unknown, token?: string): Promise<TestResponse> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return fetch(`http://localhost:${target.port}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  }) as Promise<TestResponse>;
}

const uniqueEmail = () => `user-${randomUUID()}@example.com`;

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

/** Asks for a login code, and reads it (and the link) from the email. */
async function requestCode(email: string, target = server): Promise<{ code: string; link: URL }> {
  const before = (await emailsTo(email)).length;
  const response = await call(target, '/auth/email-login', { email });
  assert.equal(response.status, 204);
  const emails = await emailsTo(email);
  assert.equal(emails.length, before + 1, 'one new email');
  const last = emails.at(-1)!;
  assert.equal(last.subject, 'Your login code');
  const code = /code is (\d{6})/.exec(last.text)![1]!;
  const link = new URL(/(http:\/\/\S+\/email-login\?\S+)/.exec(last.text)![1]!);
  return { code, link };
}

/** Lets the next code be sent at once (one email a minute per address). */
const aMinuteLater = (email: string) =>
  db.owner`UPDATE ub.verifications SET created_at = created_at - interval '2 minutes'
           WHERE identifier = ${'sent:email-login:' + email}`;

const verify = (email: string, code: string, target = server) =>
  call(target, '/auth/email-login/verify', { email, code });

describe('email login', () => {
  test('GET /auth/providers says whether it is on', async () => {
    assert.equal((await (await call(server, '/auth/providers')).json()).emailLogin, true);
    assert.equal((await (await call(off, '/auth/providers')).json()).emailLogin, false);
  });

  test('an unknown address: the code creates the account, verified, and logs in', async () => {
    const email = uniqueEmail();
    const { code, link } = await requestCode(email);
    // The link: the frontend's page, with the same code.
    assert.equal(link.origin + link.pathname, 'http://localhost:10100/email-login');
    assert.deepEqual(Object.fromEntries(link.searchParams), { email, code });

    const response = await verify(email, code);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('set-cookie') ?? '', /^unobase_session=/);
    const { user, token } = await response.json();
    assert.deepEqual([user.email, user.emailVerified, user.roles], [email, true, []]);
    const me = await call(server, '/auth/me', undefined, token);
    assert.equal((await me.json()).id, user.id);
    // No password: no credential account.
    const accounts = await db.owner`SELECT provider_id FROM ub.accounts WHERE user_id = ${user.id}`;
    assert.equal(accounts.length, 0);
  });

  test('a known address: the same user; the code works once', async () => {
    const email = uniqueEmail();
    const signup = await (await call(server, '/auth/signup', { email, password: PASSWORD })).json();
    await db.owner`UPDATE ub.users SET email_verified = true WHERE id = ${signup.user.id}`;
    const { code } = await requestCode(email);
    const response = await verify(email, code);
    assert.equal((await response.json()).user.id, signup.user.id);
    const again = await verify(email, code);
    assert.equal(again.status, 400);
    assert.equal((await again.json()).error, 'invalid_code');
    // The password still works.
    assert.equal((await call(server, '/auth/login', { email, password: PASSWORD })).status, 200);
  });

  test('5 wrong codes kill the code', async () => {
    const email = uniqueEmail();
    const { code } = await requestCode(email);
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      const response = await verify(email, wrong);
      assert.equal((await response.json()).error, 'invalid_code', `attempt ${i + 1}`);
    }
    const right = await verify(email, code);
    assert.equal(right.status, 400);
    assert.equal((await right.json()).error, 'too_many_attempts');
  });

  test('an expired code', async () => {
    const email = uniqueEmail();
    const { code } = await requestCode(email);
    await db.owner`UPDATE ub.verifications SET expires_at = now() - interval '1 second'
                   WHERE identifier = ${'sign-in-otp-' + email}`;
    const response = await verify(email, code);
    assert.equal((await response.json()).error, 'code_expired');
  });

  test('one email a minute per address; a new email replaces the previous code', async () => {
    const email = uniqueEmail();
    const first = await requestCode(email);
    // Within the minute: 204 again, no email.
    assert.equal((await call(server, '/auth/email-login', { email })).status, 204);
    assert.equal((await emailsTo(email)).length, 1);

    await aMinuteLater(email);
    const second = await requestCode(email);
    assert.notEqual(second.code, first.code);
    assert.equal((await (await verify(email, first.code)).json()).error, 'invalid_code');
    assert.equal((await verify(email, second.code)).status, 200);
  });

  test('bad requests: an invalid address, a code that is not 6 digits', async () => {
    assert.equal((await (await call(server, '/auth/email-login', { email: 'nope' })).json()).error, 'invalid_email');
    assert.equal((await (await verify(uniqueEmail(), 'abc')).json()).error, 'invalid_code');
  });

  test("an account that never confirmed its address loses its password and sessions: they weren't proven", async () => {
    const email = uniqueEmail();
    const squatter = await (await call(server, '/auth/signup', { email, password: PASSWORD })).json();
    assert.equal((await call(server, '/auth/me', undefined, squatter.token)).status, 200);

    const { code } = await requestCode(email);
    const owner = await (await verify(email, code)).json();
    assert.equal(owner.user.id, squatter.user.id);
    assert.equal(owner.user.emailVerified, true);
    assert.equal((await call(server, '/auth/me', undefined, squatter.token)).status, 401);
    assert.equal((await call(server, '/auth/login', { email, password: PASSWORD })).status, 401);
    assert.equal((await call(server, '/auth/me', undefined, owner.token)).status, 200);
  });

  test('auth.email-login.signup=false: an unknown address gets no email, still 204', async () => {
    const email = uniqueEmail();
    assert.equal((await call(noSignup, '/auth/email-login', { email })).status, 204);
    assert.equal((await emailsTo(email)).length, 0);
    assert.equal((await (await verify(email, '123456', noSignup)).json()).error, 'invalid_code');

    // A known address still logs in.
    const known = uniqueEmail();
    await call(noSignup, '/auth/signup', { email: known, password: PASSWORD });
    const { code } = await requestCode(known, noSignup);
    assert.equal((await verify(known, code, noSignup)).status, 200);
  });

  test('off (the default): the endpoints answer 404', async () => {
    assert.equal((await call(off, '/auth/email-login', { email: uniqueEmail() })).status, 404);
    assert.equal((await call(off, '/auth/email-login/verify', { email: uniqueEmail(), code: '123456' })).status, 404);
  });
});

describe("the project's email texts: ub.auth_email(kind, link, code)", () => {
  test('the hook gets the code', async () => {
    await db.owner.unsafe(`
      CREATE FUNCTION ub.auth_email(kind text, link text, code text)
      RETURNS TABLE (subject text, body text, html text)
      LANGUAGE sql
      AS $$
          SELECT 'Demo code ' || code, 'Type ' || code || ' or open ' || link, NULL
          WHERE kind = 'email_login'
      $$`);
    try {
      const email = uniqueEmail();
      await call(server, '/auth/email-login', { email });
      const [sent] = await emailsTo(email);
      const code = /^Demo code (\d{6})$/.exec(sent!.subject)![1]!;
      assert.match(sent!.text, new RegExp(`^Type ${code} or open http://localhost:10100/email-login\\?`));
      assert.equal((await verify(email, code)).status, 200);
      // The verification email, which the hook doesn't answer: the framework's text.
      await call(server, '/auth/signup', { email: uniqueEmail(), password: PASSWORD });
    } finally {
      await db.owner.unsafe('DROP FUNCTION ub.auth_email(text, text, text)');
    }
  });
});

test('more requests at once than the pool has connections: every email leaves', { timeout: 20_000 }, async () => {
  const small = await start({
    env: { ...db.env(), 'db.pool-size': '2', 'auth.email-login.enabled': 'true', 'auth.email-login.signup': 'true' },
  });
  const emails = Array.from({ length: 6 }, uniqueEmail);
  const answers = Promise.all(emails.map((email) => call(small, '/auth/email-login', { email })));
  const late = new Promise<'waiting'>((resolve) => setTimeout(() => resolve('waiting'), 10_000).unref());
  const done = await Promise.race([answers, late]);
  if (done === 'waiting') {
    // Free the connections, or closing would wait too.
    await db.owner`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE state = 'idle in transaction'`;
  }
  await small.close();
  assert.notEqual(done, 'waiting', 'the backend waits for its own connections');
  for (const email of emails) assert.equal((await emailsTo(email)).length, 1);
});
