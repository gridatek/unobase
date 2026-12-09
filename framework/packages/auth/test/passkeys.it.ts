/**
 * Passkeys (docs/auth/passwordless.md) on a real server and PostgreSQL migrated by Flyway with the demo's db/ folder, with
 * a software authenticator making real WebAuthn answers (soft-authenticator.ts). Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

import { type Bend, SoftAuthenticator } from './soft-authenticator.ts';

const PASSWORD = 'correct-horse-battery';
const APP = 'http://localhost:10100';

let db: Database;
let server: RunningServer;
/** UB_AUTH_EMAIL_LOGIN_ENABLED=true: email login counts as a way to log in. */
let withEmailLogin: RunningServer;
/** Passkeys off (the default). */
let off: RunningServer;

before(async () => {
  db = await startDatabase();
  server = await start({
    env: {
      ...db.env(),
      UB_AUTH_PASSKEYS_ENABLED: 'true',
      UB_AUTH_PASSKEYS_RP_ID: 'localhost',
      UB_AUTH_PASSKEYS_RP_NAME: 'localhost',
    },
    handleSignals: false,
  });
  withEmailLogin = await start({
    env: {
      ...db.env(),
      UB_AUTH_PASSKEYS_ENABLED: 'true',
      UB_AUTH_PASSKEYS_RP_ID: 'localhost',
      UB_AUTH_PASSKEYS_RP_NAME: 'localhost',
      UB_AUTH_EMAIL_LOGIN_ENABLED: 'true',
      UB_AUTH_EMAIL_LOGIN_SIGNUP: 'true',
    },
    handleSignals: false,
  });
  off = await start({ env: db.env(), handleSignals: false });
});

after(async () => {
  await server?.close();
  await withEmailLogin?.close();
  await off?.close();
  await db?.stop();
});

type TestResponse = Omit<Response, 'json'> & { json(): Promise<any> };

function call(
  path: string,
  {
    method,
    body,
    token,
    target = server,
  }: {
    method?: string;
    body?: unknown;
    token?: string;
    target?: RunningServer;
  },
): Promise<TestResponse> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return fetch(`http://localhost:${target.port}${path}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  }) as Promise<TestResponse>;
}

/** A user with a confirmed address, logged in. */
async function verifiedUser(target = server): Promise<{ id: string; email: string; token: string }> {
  const email = `user-${randomUUID()}@example.com`;
  const { user, token } = await (await call('/auth/signup', { body: { email, password: PASSWORD }, target })).json();
  await db.owner`UPDATE ub_auth.users SET email_verified = true WHERE id = ${user.id}`;
  return { id: user.id, email, token };
}

/** Adds a passkey made by `device`; the response of /auth/passkeys/register. */
async function addPasskey(token: string, device: SoftAuthenticator, bend: Bend = {}, name?: string, target = server) {
  const start = await call('/auth/passkeys/register/options', {
    body: {},
    token,
    target,
  });
  assert.equal(start.status, 200);
  const { options, flow } = await start.json();
  return call('/auth/passkeys/register', {
    body: { response: device.create(options, bend), flow, name },
    token,
    target,
  });
}

/** Logs in with a passkey made by `device`; the response of /auth/passkeys/login. */
async function passkeyLogin(device: SoftAuthenticator, bend: Bend = {}, target = server) {
  const { options, flow } = await (await call('/auth/passkeys/login/options', { body: {}, target })).json();
  return call('/auth/passkeys/login', {
    body: { response: device.get(options, bend), flow },
    target,
  });
}

async function emailsTo(address: string): Promise<{ subject: string; text: string }[]> {
  const rows = await db.owner<{ payload: { subject: string; text: string } }[]>`
    SELECT payload FROM ub_jobs.jobs WHERE kind = 'send_email' AND payload ->> 'to' = ${address} ORDER BY id`;
  return rows.map((r) => r.payload);
}

describe('passkeys', () => {
  test('GET /auth/providers says whether they are on', async () => {
    assert.equal((await (await call('/auth/providers', {})).json()).passkeys, true);
    assert.equal((await (await call('/auth/providers', { target: off })).json()).passkeys, false);
  });

  test('add one, then log in with it: no email to type; the user is told by email', async () => {
    const user = await verifiedUser();
    const device = new SoftAuthenticator(APP);

    const start = await call('/auth/passkeys/register/options', {
      body: {},
      token: user.token,
    });
    const { options } = await start.json();
    assert.equal(options.rp.id, 'localhost');
    assert.equal(options.user.name, user.email);
    assert.equal(options.authenticatorSelection.userVerification, 'required');
    assert.equal(options.authenticatorSelection.residentKey, 'required');
    assert.equal(options.attestation, 'none');

    const added = await addPasskey(user.token, device, {}, 'My laptop');
    assert.equal(added.status, 201);
    const passkey = await added.json();
    assert.deepEqual([passkey.name, passkey.lastUsedAt], ['My laptop', null]);
    const email = (await emailsTo(user.email)).at(-1)!;
    assert.equal(email.subject, 'A passkey was added to your account');
    assert.match(email.text, /"My laptop"/);

    const login = await passkeyLogin(device);
    assert.equal(login.status, 200);
    assert.match(login.headers.get('set-cookie') ?? '', /^unobase_session=/);
    const session = await login.json();
    assert.equal(session.user.id, user.id);
    assert.equal((await (await call('/auth/me', { token: session.token })).json()).id, user.id);

    const [listed] = await (await call('/auth/passkeys', { token: user.token })).json();
    assert.equal(listed.id, passkey.id);
    assert.notEqual(listed.lastUsedAt, null);
  });

  test('a synced passkey (counter always 0) logs in again and again; without a name: "Passkey"', async () => {
    const user = await verifiedUser();
    const device = new SoftAuthenticator(APP, { synced: true });
    assert.equal((await (await addPasskey(user.token, device)).json()).name, 'Passkey');
    for (let i = 0; i < 2; i++) {
      assert.equal((await passkeyLogin(device)).status, 200);
    }
  });

  test('a counter going back (a cloned key) is refused', async () => {
    const user = await verifiedUser();
    const device = new SoftAuthenticator(APP);
    await addPasskey(user.token, device);
    assert.equal((await passkeyLogin(device, { counter: 5 })).status, 200);
    const cloned = await passkeyLogin(device, { counter: 3 });
    assert.equal(cloned.status, 401);
    assert.equal((await cloned.json()).error, 'invalid_passkey');
  });

  test('refused: another origin, another RP ID, another challenge, no user verification', async () => {
    const user = await verifiedUser();
    const device = new SoftAuthenticator(APP);
    for (const bend of [{ origin: 'https://evil.example' }, { rpId: 'evil.example' }, { userVerified: false }]) {
      const added = await addPasskey(user.token, device, bend);
      assert.equal(added.status, 400, JSON.stringify(bend));
      assert.equal((await added.json()).error, 'invalid_passkey');
    }
    assert.equal((await addPasskey(user.token, device)).status, 201);
    const challenge = Buffer.from('not the challenge').toString('base64url');
    for (const bend of [
      { origin: 'https://evil.example' },
      { rpId: 'evil.example' },
      { challenge },
      { userVerified: false },
    ]) {
      const login = await passkeyLogin(device, bend);
      assert.equal(login.status, 401, JSON.stringify(bend));
      assert.equal((await login.json()).error, 'invalid_passkey');
    }
  });

  test('a flow works once, and only as given', async () => {
    const user = await verifiedUser();
    const device = new SoftAuthenticator(APP);
    await addPasskey(user.token, device);
    const { options, flow } = await (await call('/auth/passkeys/login/options', { body: {} })).json();
    const response = device.get(options);
    assert.equal((await call('/auth/passkeys/login', { body: { response, flow } })).status, 200);
    const again = await call('/auth/passkeys/login', {
      body: { response, flow },
    });
    assert.equal((await again.json()).error, 'invalid_flow');
    for (const bad of ['', 'nope', `${flow}; unobase_session=x`]) {
      const answer = await call('/auth/passkeys/login', {
        body: { response: device.get(options), flow: bad },
      });
      assert.equal((await answer.json()).error, 'invalid_flow', bad);
    }
  });

  test('an unknown passkey cannot log in', async () => {
    const login = await passkeyLogin(new SoftAuthenticator(APP));
    assert.equal(login.status, 401);
    assert.equal((await login.json()).error, 'invalid_passkey');
  });

  test('adding one needs a confirmed address and a session less than a day old', async () => {
    const email = `user-${randomUUID()}@example.com`;
    const { token } = await (await call('/auth/signup', { body: { email, password: PASSWORD } })).json();
    const unverified = await call('/auth/passkeys/register/options', {
      body: {},
      token,
    });
    assert.equal(unverified.status, 403);
    assert.equal((await unverified.json()).error, 'email_not_verified');

    const user = await verifiedUser();
    await db.owner`UPDATE ub_auth.sessions SET created_at = now() - interval '2 days' WHERE token = ${user.token}`;
    const stale = await call('/auth/passkeys/register/options', {
      body: {},
      token: user.token,
    });
    assert.equal(stale.status, 403);
    assert.equal((await stale.json()).error, 'session_not_fresh');

    assert.equal((await call('/auth/passkeys/register/options', { body: {} })).status, 401);
  });

  test("rename and remove; another user's passkey is not found", async () => {
    const user = await verifiedUser();
    const other = await verifiedUser();
    const device = new SoftAuthenticator(APP);
    const { id } = await (await addPasskey(user.token, device)).json();

    const renamed = await call(`/auth/passkeys/${id}`, {
      method: 'PATCH',
      body: { name: ' Phone ' },
      token: user.token,
    });
    assert.equal((await renamed.json()).name, 'Phone');
    const empty = await call(`/auth/passkeys/${id}`, {
      method: 'PATCH',
      body: { name: ' ' },
      token: user.token,
    });
    assert.equal((await empty.json()).error, 'invalid_name');

    for (const [method, body] of [
      ['PATCH', { name: 'Mine' }],
      ['DELETE', undefined],
    ] as const) {
      assert.equal(
        (
          await call(`/auth/passkeys/${id}`, {
            method,
            body,
            token: other.token,
          })
        ).status,
        404,
      );
      assert.equal(
        (
          await call(`/auth/passkeys/not-a-uuid`, {
            method,
            body,
            token: user.token,
          })
        ).status,
        404,
      );
    }
    assert.deepEqual(await (await call('/auth/passkeys', { token: other.token })).json(), []);

    assert.equal(
      (
        await call(`/auth/passkeys/${id}`, {
          method: 'DELETE',
          token: user.token,
        })
      ).status,
      204,
    );
    assert.deepEqual(await (await call('/auth/passkeys', { token: user.token })).json(), []);
    assert.equal((await passkeyLogin(device)).status, 401);
  });

  test('the last way to log in cannot be removed', async () => {
    for (const target of [server, withEmailLogin]) {
      const user = await verifiedUser(target);
      const first = await (await addPasskey(user.token, new SoftAuthenticator(APP), {}, undefined, target)).json();
      // No password, no provider: the passkey is all that is left.
      await db.owner`DELETE FROM ub_auth.accounts WHERE user_id = ${user.id}`;
      const remove = await call(`/auth/passkeys/${first.id}`, {
        method: 'DELETE',
        token: user.token,
        target,
      });
      if (target === withEmailLogin) {
        // Email login is still there.
        assert.equal(remove.status, 204);
        continue;
      }
      assert.equal(remove.status, 409);
      assert.equal((await remove.json()).error, 'last_login_method');

      // With a second passkey, the first can go.
      await addPasskey(user.token, new SoftAuthenticator(APP), {}, undefined, target);
      assert.equal(
        (
          await call(`/auth/passkeys/${first.id}`, {
            method: 'DELETE',
            token: user.token,
          })
        ).status,
        204,
      );
    }
  });

  test('off (the default): the endpoints answer 404', async () => {
    const user = await verifiedUser(off);
    for (const path of ['/auth/passkeys/register/options', '/auth/passkeys/login/options']) {
      assert.equal((await call(path, { body: {}, token: user.token, target: off })).status, 404, path);
    }
    assert.equal((await call('/auth/passkeys', { token: user.token, target: off })).status, 404);
  });
});
