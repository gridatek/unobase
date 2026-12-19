/**
 * External mode (docs/auth/external-auth.md) on a real server and PostgreSQL migrated by Flyway with the demo's db/ folder.
 * The login server is the fake OpenID Connect provider of the tests, signing access tokens. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';

import WebSocket from 'ws';

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

import { FakeOidcProvider } from './fake-oidc.ts';

const AUDIENCE = 'demo-api';

let db: Database;
let provider: FakeOidcProvider;
let server: RunningServer;

function externalEnv(): Record<string, string> {
  return {
    ...db.env(),
    'auth.mode': 'external',
    'auth.external.issuer': provider.issuer,
    'auth.external.audience': AUDIENCE,
    'auth.external.client-id': 'demo-web',
    'auth.external.roles-claim': 'realm_access.roles',
    'auth.external.scope': 'openid email profile',
  };
}

before(async () => {
  db = await startDatabase();
  provider = new FakeOidcProvider();
  await provider.start();
  server = await start({ env: externalEnv(), handleSignals: false });
});

after(async () => {
  await server?.close();
  await provider?.stop();
  await db?.stop();
});

type TestResponse = Omit<Response, 'json'> & { json(): Promise<any> };

function call(path: string, { token, body }: { token?: string; body?: unknown } = {}): Promise<TestResponse> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return fetch(`http://localhost:${server.port}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  }) as Promise<TestResponse>;
}

/** A login server user: its `sub` and the claims of its tokens. */
function person(claims: Record<string, unknown> = {}): Record<string, unknown> {
  const sub = randomUUID();
  return { sub, aud: AUDIENCE, email: `${sub}@example.com`, email_verified: true, name: 'Ada', ...claims };
}

describe('tokens', () => {
  test('GET /auth/config: the login server for the frontend; in default mode, { mode: default }', async () => {
    assert.deepEqual(await (await call('/auth/config')).json(), {
      mode: 'external',
      issuer: provider.issuer,
      clientId: 'demo-web',
      audience: AUDIENCE,
      scope: 'openid email profile',
    });
    const plain = await start({ env: db.env(), handleSignals: false });
    try {
      const answer = await fetch(`http://localhost:${plain.port}/auth/config`);
      assert.deepEqual(await answer.json(), { mode: 'default' });
    } finally {
      await plain.close();
    }
  });

  test('a valid token: the user, copied into ub_auth.users with its account', async () => {
    const claims = person({ email: 'Ada.Lovelace@Example.com' });
    const me = await call('/auth/me', { token: provider.accessToken(claims) });
    assert.equal(me.status, 200);
    const user = await me.json();
    assert.deepEqual(
      { ...user, id: undefined },
      { id: undefined, email: 'ada.lovelace@example.com', emailVerified: true, roles: [], twoFactor: false },
    );
    const [row] = await db.owner`
      SELECT u.email, u.name, u.email_verified, a.provider_id, a.account_id
      FROM ub_auth.users u JOIN ub_auth.accounts a ON a.user_id = u.id WHERE u.id = ${user.id}`;
    assert.deepEqual(
      { ...row },
      {
        email: 'ada.lovelace@example.com',
        name: 'Ada',
        email_verified: true,
        provider_id: 'external',
        account_id: claims['sub'],
      },
    );

    // The same user later: the same copy; a new address or name at the login server updates it.
    const again = await (await call('/auth/me', { token: provider.accessToken(claims) })).json();
    assert.equal(again.id, user.id);
    const renamed = { ...claims, email: 'ada@example.org', name: 'Ada L.' };
    assert.equal((await (await call('/auth/me', { token: provider.accessToken(renamed) })).json()).id, user.id);
    const [updated] = await db.owner`SELECT email, name FROM ub_auth.users WHERE id = ${user.id}`;
    assert.deepEqual({ ...updated }, { email: 'ada@example.org', name: 'Ada L.' });
    const [count] =
      await db.owner`SELECT count(*)::int AS n FROM ub_auth.accounts WHERE account_id = ${claims['sub'] as string}`;
    assert.equal(count!.n, 1);
  });

  test('refused: expired, not yet valid, for another app, another issuer, an unknown key, HS256, no email', async () => {
    const claims = person();
    const now = Math.floor(Date.now() / 1000);
    const tokens: Record<string, string> = {
      expired: provider.accessToken({ ...claims, exp: now - 60 }),
      'not yet valid': provider.accessToken({ ...claims, nbf: now + 600 }),
      'another audience': provider.accessToken({ ...claims, aud: 'other-api' }),
      'another issuer': provider.accessToken({ ...claims, iss: 'https://evil.example.com' }),
      'an unknown key': provider.accessToken(claims, 'unknown'),
      HS256: provider.accessToken(claims, 'hs256'),
      'no email': provider.accessToken({ ...claims, email: undefined }),
      'no sub': provider.accessToken({ ...claims, sub: undefined }),
      garbage: 'not-a-token',
    };
    for (const [what, token] of Object.entries(tokens)) {
      assert.equal((await call('/auth/me', { token })).status, 401, what);
      // Not an anonymous call either: the client knows it must log in again.
      assert.equal((await call('/rpc/hello', { token, body: {} })).status, 401, what);
    }
    // A few seconds of clock difference are allowed.
    assert.equal((await call('/auth/me', { token: provider.accessToken({ ...claims, exp: now - 2 }) })).status, 200);
  });

  test("an address already another user's here: 409 email_taken", async () => {
    const first = person();
    assert.equal((await call('/auth/me', { token: provider.accessToken(first) })).status, 200);
    const second = person({ email: first['email'] });
    const answer = await call('/auth/me', { token: provider.accessToken(second) });
    assert.equal(answer.status, 409);
    assert.equal((await answer.json()).error, 'email_taken');
  });

  test('no token: anonymous, as in default mode', async () => {
    assert.equal((await call('/auth/me')).status, 401);
    assert.equal(await (await call('/rpc/hello', { body: { name: 'anon' } })).json(), 'Hello, anon!');
    // Without @public in its comment, a function needs a login.
    assert.equal((await call('/rpc/list_my_projects', { body: {} })).status, 401);
  });
});

describe('roles from the token', () => {
  test('ub_auth.has_role() reads the token: admin_overview for an admin only; /auth/me shows them', async () => {
    const admin = provider.accessToken(person({ realm_access: { roles: ['offline_access', 'admin', 'admin'] } }));
    assert.deepEqual((await (await call('/auth/me', { token: admin })).json()).roles, ['admin', 'offline_access']);
    assert.equal((await call('/rpc/admin_overview', { token: admin, body: {} })).status, 200);

    const user = provider.accessToken(person());
    assert.equal((await call('/rpc/admin_overview', { token: user, body: {} })).status, 403);
  });

  test("ub_auth.grant_role refuses a login server's user", async () => {
    const claims = person();
    const { id } = await (await call('/auth/me', { token: provider.accessToken(claims) })).json();
    await assert.rejects(db.owner`SELECT ub_auth.grant_role(${id}, 'admin')`, /roles come from the login server/);
    await assert.rejects(db.owner`SELECT ub_auth.revoke_role(${id}, 'admin')`, /roles come from the login server/);
  });
});

test("default mode's auth endpoints answer 404, with or without a token", async () => {
  const token = provider.accessToken(person());
  for (const [path, body] of [
    ['/auth/login', { email: 'a@example.com', password: 'x' }],
    ['/auth/signup', { email: 'a@example.com', password: 'x' }],
    ['/auth/logout', {}],
    ['/auth/providers', undefined],
    ['/auth/email-login', { email: 'a@example.com' }],
    ['/auth/passkeys', undefined],
    ['/auth/two-factor/setup', {}],
    ['/auth/sign-in/social', { provider: 'oidc' }],
    ['/auth/list-accounts', undefined],
  ] as const) {
    assert.equal((await call(path, { body })).status, 404, path);
    assert.equal((await call(path, { body, token })).status, 404, `${path} with a token`);
  }
});

test("the backend doesn't start when the login server can't be reached", async () => {
  await assert.rejects(
    start({
      env: { ...externalEnv(), 'auth.external.issuer': 'http://127.0.0.1:9/realms/none' },
      handleSignals: false,
    }),
    /can't read the login server's discovery document at http:\/\/127\.0\.0\.1:9\/realms\/none/,
  );
});

describe('realtime with short tokens', () => {
  test('a socket takes a new token of the same user and keeps going; another user’s closes it', async () => {
    const claims = person();
    const ws = new WebSocket(`ws://localhost:${server.port}/realtime/socket`);
    const messages: any[] = [];
    const next = () =>
      new Promise<any>((resolve) => {
        const check = () => (messages.length > 0 ? resolve(messages.shift()) : setTimeout(check, 10));
        check();
      });
    ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
    const closed = new Promise<number>((resolve) => ws.on('close', (code) => resolve(code)));
    await new Promise((resolve) => ws.once('open', resolve));

    ws.send(JSON.stringify({ type: 'auth', token: provider.accessToken(claims) }));
    assert.equal((await next()).type, 'ready');
    ws.send(JSON.stringify({ type: 'auth', token: provider.accessToken(claims) }));
    assert.deepEqual(await next(), { type: 'authenticated' });
    ws.send(JSON.stringify({ type: 'join', channel: 'user' }));
    assert.equal((await next()).type, 'joined');

    ws.send(JSON.stringify({ type: 'auth', token: provider.accessToken(person()) }));
    assert.equal((await next()).code, 'unauthorized');
    assert.equal(await closed, 4401);
  });

  test('the event stream opens with an access token', async () => {
    const abort = new AbortController();
    const response = await fetch(`http://localhost:${server.port}/realtime/events`, {
      headers: { Authorization: `Bearer ${provider.accessToken(person())}`, Accept: 'text/event-stream' },
      signal: abort.signal,
    });
    assert.equal(response.status, 200);
    const reader = response.body!.getReader();
    let text = '';
    while (!text.includes('event: ready')) text += new TextDecoder().decode((await reader.read()).value);
    abort.abort();
  });
});
