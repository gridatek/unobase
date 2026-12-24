/**
 * Two-factor authentication (docs/auth/two-factor.md) on a real server and PostgreSQL migrated by Flyway with the demo's
 * db/ folder. The codes are computed from the secret, as an authenticator app does (totp.ts). Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, test } from 'node:test';

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

import { dbFor } from '../../core/src/db.ts';
import { SoftAuthenticator } from './soft-authenticator.ts';
import { totp } from './totp.ts';

const PASSWORD = 'correct-horse-battery';
const APP = 'http://localhost:10100';

let db: Database;
let server: RunningServer;
/** auth.two-factor.required-roles=admin */
let strict: RunningServer;
/** Two-factor off (the default). */
let off: RunningServer;

before(async () => {
  db = await startDatabase();
  const env = {
    ...db.env(),
    'auth.two-factor.enabled': 'true',
    'auth.two-factor.issuer': 'localhost',
    'auth.email-login.enabled': 'true',
    'auth.email-login.signup': 'true',
    'auth.passkeys.enabled': 'true',
    'auth.passkeys.rp-id': 'localhost',
    'auth.passkeys.rp-name': 'localhost',
  };
  server = await start({ env });
  strict = await start({ env: { ...env, 'auth.two-factor.required-roles': 'admin' } });
  off = await start({ env: db.env() });
});

after(async () => {
  await server?.close();
  await strict?.close();
  await off?.close();
  await db?.stop();
});

// Only 3 codes are valid at a time (one step of drift each way), and each works once: the tests forget the used ones.
beforeEach(async () => {
  await db.owner`DELETE FROM ub.verifications WHERE identifier LIKE 'totp-used:%'`;
});

type TestResponse = Omit<Response, 'json'> & { json(): Promise<any> };

function call(
  path: string,
  { body, token, target = server }: { body?: unknown; token?: string; target?: RunningServer } = {},
): Promise<TestResponse> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return fetch(`http://localhost:${target.port}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  }) as Promise<TestResponse>;
}

interface User {
  id: string;
  email: string;
  token: string;
}

/** A user with a confirmed address and a password, logged in. */
async function newUser(target = server): Promise<User> {
  const email = `user-${randomUUID()}@example.com`;
  const { user, token } = await (await call('/auth/signup', { body: { email, password: PASSWORD }, target })).json();
  await db.owner`UPDATE ub.users SET email_verified = true WHERE id = ${user.id}`;
  return { id: user.id, email, token };
}

/** Turns two-factor on: the secret (for codes) and the recovery codes. */
async function enable(user: User, target = server): Promise<{ secret: string; recoveryCodes: string[] }> {
  const { secret } = await (
    await call('/auth/two-factor/setup', { body: { password: PASSWORD }, token: user.token, target })
  ).json();
  const enabled = await call('/auth/two-factor/enable', { body: { code: totp(secret) }, token: user.token, target });
  assert.equal(enabled.status, 200);
  await db.owner`DELETE FROM ub.verifications WHERE identifier LIKE 'totp-used:%'`;
  return { secret, recoveryCodes: (await enabled.json()).recoveryCodes };
}

async function login(user: User, target = server): Promise<TestResponse> {
  return call('/auth/login', { body: { email: user.email, password: PASSWORD }, target });
}

async function ticketFor(user: User, target = server): Promise<string> {
  const answer = await (await login(user, target)).json();
  assert.equal(answer.twoFactorRequired, true);
  return answer.ticket;
}

async function emailsTo(address: string): Promise<{ subject: string; text: string }[]> {
  const rows = await db.owner<{ payload: { subject: string; text: string } }[]>`
    SELECT payload FROM ub.jobs WHERE kind = 'send_email' AND payload ->> 'to' = ${address} ORDER BY id`;
  return rows.map((r) => r.payload);
}

describe('turning it on', () => {
  test('setup, then a code: on, with 10 recovery codes; the session keeps its token; an email tells the user', async () => {
    const user = await newUser();
    assert.equal((await (await call('/auth/providers')).json()).twoFactor, true);
    assert.equal((await (await call('/auth/me', { token: user.token })).json()).twoFactor, false);

    const noPassword = await call('/auth/two-factor/setup', { body: {}, token: user.token });
    assert.equal((await noPassword.json()).error, 'password_required');
    const badPassword = await call('/auth/two-factor/setup', {
      body: { password: 'wrong-password' },
      token: user.token,
    });
    assert.equal((await badPassword.json()).error, 'invalid_password');
    const setup = await (
      await call('/auth/two-factor/setup', { body: { password: PASSWORD }, token: user.token })
    ).json();
    const url = new URL(setup.otpauthUrl);
    assert.equal(url.protocol, 'otpauth:');
    assert.equal(url.host, 'totp');
    assert.equal(decodeURIComponent(url.pathname), `/localhost:${user.email}`);
    assert.equal(url.searchParams.get('issuer'), 'localhost');
    assert.equal(url.searchParams.get('secret'), setup.secret);
    // Nothing is on before a code.
    assert.equal((await (await call('/auth/me', { token: user.token })).json()).twoFactor, false);
    assert.equal((await login(user)).status, 200);

    const wrong = await call('/auth/two-factor/enable', { body: { code: '000000' }, token: user.token });
    assert.equal((await wrong.json()).error, 'invalid_code');
    const enabled = await call('/auth/two-factor/enable', { body: { code: totp(setup.secret) }, token: user.token });
    const { recoveryCodes } = await enabled.json();
    assert.equal(recoveryCodes.length, 10);
    for (const code of recoveryCodes) assert.match(code, /^[A-Za-z0-9]{5}-[A-Za-z0-9]{5}$/);

    const me = await call('/auth/me', { token: user.token });
    assert.equal(me.status, 200, 'the same token still works');
    assert.equal((await me.json()).twoFactor, true);
    const [session] = await db.owner`SELECT two_factor FROM ub.sessions WHERE token = ${user.token}`;
    assert.equal(session!.two_factor, true);
    assert.equal((await emailsTo(user.email)).at(-1)!.subject, 'Two-factor authentication is on');

    const again = await call('/auth/two-factor/setup', { body: { password: PASSWORD }, token: user.token });
    assert.equal((await again.json()).error, 'already_enabled');
  });

  test('without a password (email login, passkeys, a provider): a login less than a day old; enable needs a setup', async () => {
    const user = await newUser();
    await db.owner`DELETE FROM ub.accounts WHERE user_id = ${user.id}`;
    const enableFirst = await call('/auth/two-factor/enable', { body: { code: '123456' }, token: user.token });
    assert.equal((await enableFirst.json()).error, 'setup_required');
    const setup = await call('/auth/two-factor/setup', { body: {}, token: user.token });
    const { secret } = await setup.json();
    assert.equal(
      (await call('/auth/two-factor/enable', { body: { code: totp(secret) }, token: user.token })).status,
      200,
    );
    await db.owner`UPDATE ub.sessions SET created_at = now() - interval '2 days' WHERE token = ${user.token}`;
    const stale = await call('/auth/two-factor/disable', { body: { code: totp(secret, 1) }, token: user.token });
    assert.equal(stale.status, 403);
    assert.equal((await stale.json()).error, 'session_not_fresh');
  });
});

describe('logging in with it', () => {
  test('a password login gets a ticket, no session; the code opens it, once; a code works once', async () => {
    const user = await newUser();
    const { secret } = await enable(user);

    const first = await login(user);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('set-cookie')?.includes('unobase_session=') ?? false, false);
    const { ticket, user: absent } = await first.json();
    assert.equal(absent, undefined);

    const code = totp(secret);
    const verified = await call('/auth/two-factor/verify', { body: { ticket, code } });
    assert.equal(verified.status, 200);
    assert.match(verified.headers.get('set-cookie') ?? '', /^unobase_session=/);
    const session = await verified.json();
    assert.equal(session.user.id, user.id);
    assert.equal(session.user.twoFactor, true);
    assert.equal((await call('/auth/me', { token: session.token })).status, 200);
    const [row] = await db.owner`SELECT two_factor FROM ub.sessions WHERE token = ${session.token}`;
    assert.equal(row!.two_factor, true);

    const reused = await call('/auth/two-factor/verify', { body: { ticket, code: totp(secret, 1) } });
    assert.equal((await reused.json()).error, 'invalid_ticket');
    // The same code on a new ticket: seen once already.
    const replay = await call('/auth/two-factor/verify', { body: { ticket: await ticketFor(user), code } });
    assert.equal((await replay.json()).error, 'invalid_code');
  });

  test("one step of clock drift is accepted, two aren't", async () => {
    const user = await newUser();
    const { secret } = await enable(user);
    const far = await call('/auth/two-factor/verify', {
      body: { ticket: await ticketFor(user), code: totp(secret, 2) },
    });
    assert.equal((await far.json()).error, 'invalid_code');
    const near = await call('/auth/two-factor/verify', {
      body: { ticket: await ticketFor(user), code: totp(secret, -1) },
    });
    assert.equal(near.status, 200);
  });

  test('5 wrong codes kill the ticket', async () => {
    const user = await newUser();
    const { secret } = await enable(user);
    const ticket = await ticketFor(user);
    for (let i = 0; i < 5; i++) {
      const wrong = await call('/auth/two-factor/verify', { body: { ticket, code: '000000' } });
      assert.equal((await wrong.json()).error, 'invalid_code', `attempt ${i + 1}`);
    }
    const right = await call('/auth/two-factor/verify', { body: { ticket, code: totp(secret) } });
    assert.equal((await right.json()).error, 'too_many_attempts');
  });

  test('a recovery code works once; an email says how many are left', async () => {
    const user = await newUser();
    const { recoveryCodes } = await enable(user);
    const used = await call('/auth/two-factor/verify', {
      body: { ticket: await ticketFor(user), recoveryCode: recoveryCodes[0] },
    });
    assert.equal(used.status, 200);
    const email = (await emailsTo(user.email)).at(-1)!;
    assert.equal(email.subject, 'A recovery code was used');
    assert.match(email.text, /You have 9 left/);
    const again = await call('/auth/two-factor/verify', {
      body: { ticket: await ticketFor(user), recoveryCode: recoveryCodes[0] },
    });
    assert.equal((await again.json()).error, 'invalid_code');
  });

  test('an email login asks too; a passkey login does not (two factors already)', async () => {
    const user = await newUser();
    const device = new SoftAuthenticator(APP);
    const start = await (await call('/auth/passkeys/register/options', { body: {}, token: user.token })).json();
    await call('/auth/passkeys/register', {
      body: { response: device.create(start.options), flow: start.flow },
      token: user.token,
    });
    const { secret } = await enable(user);

    await call('/auth/email-login', { body: { email: user.email } });
    const [mail] = (await emailsTo(user.email)).filter((e) => e.subject === 'Your login code');
    const emailCode = /code is (\d{6})/.exec(mail!.text)![1];
    const byEmail = await (
      await call('/auth/email-login/verify', { body: { email: user.email, code: emailCode } })
    ).json();
    assert.equal(byEmail.twoFactorRequired, true);
    const verified = await call('/auth/two-factor/verify', { body: { ticket: byEmail.ticket, code: totp(secret) } });
    assert.equal(verified.status, 200);

    const options = await (await call('/auth/passkeys/login/options', { body: {} })).json();
    const byPasskey = await call('/auth/passkeys/login', {
      body: { response: device.get(options.options), flow: options.flow },
    });
    const session = await byPasskey.json();
    assert.equal(session.user.id, user.id);
    const [row] = await db.owner`SELECT two_factor FROM ub.sessions WHERE token = ${session.token}`;
    assert.equal(row!.two_factor, true);
  });

  test('a password reset does not turn it off', async () => {
    const user = await newUser();
    await enable(user);
    await call('/auth/forgot-password', { body: { email: user.email } });
    const reset = (await emailsTo(user.email)).find((e) => e.subject === 'Reset your password')!;
    const token = /token=([A-Za-z0-9_-]+)/.exec(reset.text)![1];
    assert.equal((await call('/auth/reset-password', { body: { token, password: PASSWORD } })).status, 204);
    assert.equal((await (await login(user)).json()).twoFactorRequired, true);
  });

  test('bad tickets and bodies', async () => {
    for (const ticket of ['', 'nope', 'a.b', '2fa-x.c2lnbmF0dXJl; unobase_session=x']) {
      const answer = await call('/auth/two-factor/verify', { body: { ticket, code: '123456' } });
      assert.equal((await answer.json()).error, 'invalid_ticket', ticket);
    }
    const user = await newUser();
    await enable(user);
    const ticket = await ticketFor(user);
    const both = await call('/auth/two-factor/verify', { body: { ticket, code: '123456', recoveryCode: 'x' } });
    assert.equal((await both.json()).error, 'invalid_body');
    const letters = await call('/auth/two-factor/verify', { body: { ticket, code: 'abcdef' } });
    assert.equal((await letters.json()).error, 'invalid_code');
  });
});

describe('turning it off, new recovery codes', () => {
  test('off with a code: logins stop asking; the token is kept; an email tells the user', async () => {
    const user = await newUser();
    const { secret } = await enable(user);
    const wrong = await call('/auth/two-factor/disable', {
      body: { code: '000000', password: PASSWORD },
      token: user.token,
    });
    assert.equal((await wrong.json()).error, 'invalid_code');
    const noPassword = await call('/auth/two-factor/disable', { body: { code: totp(secret) }, token: user.token });
    assert.equal((await noPassword.json()).error, 'password_required');
    assert.equal(
      (await call('/auth/two-factor/disable', { body: { code: totp(secret), password: PASSWORD }, token: user.token }))
        .status,
      204,
    );
    const me = await call('/auth/me', { token: user.token });
    assert.equal((await me.json()).twoFactor, false);
    assert.equal((await emailsTo(user.email)).at(-1)!.subject, 'Two-factor authentication is off');
    const [row] = await db.owner`SELECT count(*)::int AS n FROM ub.two_factors WHERE user_id = ${user.id}`;
    assert.equal(row!.n, 0);
    assert.ok((await (await login(user)).json()).token);
  });

  test('off with a recovery code', async () => {
    const user = await newUser();
    const { recoveryCodes } = await enable(user);
    const off = await call('/auth/two-factor/disable', {
      body: { recoveryCode: recoveryCodes[3], password: PASSWORD },
      token: user.token,
    });
    assert.equal(off.status, 204);
  });

  test('new recovery codes: the old ones stop working', async () => {
    const user = await newUser();
    const { secret, recoveryCodes } = await enable(user);
    const fresh = await call('/auth/two-factor/recovery-codes', {
      body: { code: totp(secret), password: PASSWORD },
      token: user.token,
    });
    const { recoveryCodes: replaced } = await fresh.json();
    assert.equal(replaced.length, 10);
    const old = await call('/auth/two-factor/verify', {
      body: { ticket: await ticketFor(user), recoveryCode: recoveryCodes[0] },
    });
    assert.equal((await old.json()).error, 'invalid_code');
    const ok = await call('/auth/two-factor/verify', {
      body: { ticket: await ticketFor(user), recoveryCode: replaced[0] },
    });
    assert.equal(ok.status, 200);
  });

  test('10 wrong codes on a session lock its second step for 15 minutes', async () => {
    const user = await newUser();
    const { secret } = await enable(user);
    for (let i = 0; i < 10; i++) {
      const wrong = await call('/auth/two-factor/disable', {
        body: { code: '000000', password: PASSWORD },
        token: user.token,
      });
      assert.equal((await wrong.json()).error, 'invalid_code', `attempt ${i + 1}`);
    }
    const locked = await call('/auth/two-factor/disable', {
      body: { code: totp(secret), password: PASSWORD },
      token: user.token,
    });
    assert.equal(locked.status, 429);
    assert.equal((await locked.json()).error, 'too_many_attempts');
  });

  test('an administrator turns it off in SQL (a lost phone); the user is told', async () => {
    const user = await newUser();
    await enable(user);
    await db.owner`SELECT ub.disable_two_factor(${user.id}, ${APP})`;
    assert.equal((await (await call('/auth/me', { token: user.token })).json()).twoFactor, false);
    assert.equal((await emailsTo(user.email)).at(-1)!.subject, 'Two-factor authentication is off');
  });
});

describe('requiring it: auth.two-factor.required-roles', () => {
  test('an admin without it can only set it up; then everything', async () => {
    const admin = await newUser(strict);
    await db.owner`SELECT ub.grant_role(${admin.id}, 'admin')`;
    const blocked = await call('/rpc/admin_overview', { body: {}, token: admin.token, target: strict });
    assert.equal(blocked.status, 403);
    assert.equal((await blocked.json()).error, 'two_factor_required');
    assert.equal((await call('/auth/me', { token: admin.token, target: strict })).status, 200);

    await enable(admin, strict);
    assert.equal((await call('/rpc/admin_overview', { body: {}, token: admin.token, target: strict })).status, 200);
  });

  test('a session that skipped it (a social login) passes it with a code on the same session', async () => {
    const admin = await newUser(strict);
    await db.owner`SELECT ub.grant_role(${admin.id}, 'admin')`;
    const { secret } = await enable(admin, strict);
    // As a provider login opens it: no second step.
    await db.owner`UPDATE ub.sessions SET two_factor = false WHERE token = ${admin.token}`;
    const blocked = await call('/rpc/admin_overview', { body: {}, token: admin.token, target: strict });
    assert.equal((await blocked.json()).error, 'two_factor_required');
    const verified = await call('/auth/two-factor/verify', {
      body: { code: totp(secret) },
      token: admin.token,
      target: strict,
    });
    assert.equal((await verified.json()).token, admin.token);
    assert.equal((await call('/rpc/admin_overview', { body: {}, token: admin.token, target: strict })).status, 200);
  });

  test('users without the role are not asked', async () => {
    const user = await newUser(strict);
    assert.equal((await call('/auth/passkeys', { token: user.token, target: strict })).status, 200);
  });
});

test('wrong codes at once on more sessions than the pool has connections: each is answered', { timeout: 20_000 }, async () => {
  const small = await start({
    env: { ...db.env(), 'db.pool-size': '2', 'auth.two-factor.enabled': 'true', 'auth.two-factor.issuer': 'localhost' },
  });
  const users = await Promise.all([1, 2, 3].map(() => newUser()));
  for (const user of users) await enable(user);
  const answers = Promise.all(
    users.map(({ token }) => call('/auth/two-factor/verify', { body: { code: '000000' }, token, target: small })),
  );
  const late = new Promise<'waiting'>((resolve) => setTimeout(() => resolve('waiting'), 10_000).unref());
  const done = await Promise.race([answers, late]);
  if (done === 'waiting') {
    await db.owner`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE state = 'idle in transaction'`;
  }
  await small.close();
  assert.notEqual(done, 'waiting', 'the backend waits for its own connections');
  assert.deepEqual((done as TestResponse[]).map((answer) => answer.status), [400, 400, 400]);
});

test('ub.two_factor() in SQL: true when the request passed a second step', async () => {
  const user = await newUser();
  const asUser = (twoFactor?: boolean) =>
    dbFor(db.owner).asUser(user.id, async (sql) => (await sql`SELECT ub.two_factor() AS ok`)[0]!.ok, {
      twoFactor,
    });
  assert.equal(await asUser(), false);
  assert.equal(await asUser(true), true);
});

test('off (the default): the endpoints answer 404, logins are not asked', async () => {
  const user = await newUser(off);
  for (const path of ['/auth/two-factor/setup', '/auth/two-factor/verify']) {
    assert.equal((await call(path, { body: { code: '123456' }, token: user.token, target: off })).status, 404, path);
  }
  assert.equal((await (await call('/auth/providers', { target: off })).json()).twoFactor, false);
});
