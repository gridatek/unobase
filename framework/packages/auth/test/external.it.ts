/**
 * External mode (docs/auth/external-auth.md) on a real server and PostgreSQL migrated by Flyway with the demo's db/ folder.
 * The login server is the fake OpenID Connect provider of the tests, signing access tokens. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import WebSocket from 'ws';

// The compiled package, as apps have it (`build` first).
import { createClient, type ExternalLogin } from '@unobase/client';
import { type Database, frontendSettings, openSocket, type RunningServer, start, startDatabase } from '@unobase/testing';

import { browserStorage } from '../../client/test/browser-storage.ts';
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
    // Its dashboard, with its own client at the login server.
    ...frontendSettings('dashboard', 'https://admin.example.com', 'demo-admin'),
    'auth.external.roles-claim': 'realm_access.roles',
    'auth.external.scope': 'openid email profile',
  };
}

before(async () => {
  db = await startDatabase();
  provider = new FakeOidcProvider();
  await provider.start();
  server = await start({ env: externalEnv() });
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

/** The user of a token, as Better Auth's client reads it; null for a visitor. */
const userOf = async (token?: string) => (await (await call('/api/auth/get-session', { token })).json())?.user ?? null;

/** A login server user: its `sub` and the claims of its tokens. */
function person(claims: Record<string, unknown> = {}): Record<string, unknown> {
  const sub = randomUUID();
  return { sub, aud: AUDIENCE, email: `${sub}@example.com`, email_verified: true, name: 'Ada', ...claims };
}

describe('tokens', () => {
  test('GET /api/auth/config: the login server for the frontend; in default mode, the ways to log in', async () => {
    assert.deepEqual(await (await call('/api/auth/config')).json(), {
      mode: 'external',
      issuer: provider.issuer,
      clientId: 'demo-web',
      audience: AUDIENCE,
      scope: 'openid email profile',
    });
    const plain = await start({ env: db.env() });
    try {
      const answer = await fetch(`http://localhost:${plain.port}/api/auth/config`);
      assert.equal(((await answer.json()) as { mode: string }).mode, 'default');
    } finally {
      await plain.close();
    }
  });

  test('a valid token: the user, copied into ub.users with its account', async () => {
    const claims = person({ email: 'Ada.Lovelace@Example.com' });
    const user = await userOf(provider.accessToken(claims));
    assert.deepEqual(
      { ...user, id: undefined },
      {
        id: undefined,
        email: 'ada.lovelace@example.com',
        emailVerified: true,
        name: 'Ada',
        image: null,
        roles: [],
        twoFactorEnabled: false,
      },
    );
    const [row] = await db.owner`
      SELECT u.email, u.name, u.email_verified AS "emailVerified", a.provider_id AS "providerId", a.account_id AS "accountId"
      FROM ub.users u JOIN ub.accounts a ON a.user_id = u.id WHERE u.id = ${user.id}`;
    assert.deepEqual(
      { ...row },
      {
        email: 'ada.lovelace@example.com',
        name: 'Ada',
        emailVerified: true,
        providerId: 'external',
        accountId: claims['sub'],
      },
    );

    // The same user later: the same copy; a new address or name at the login server updates it.
    assert.equal((await userOf(provider.accessToken(claims))).id, user.id);
    const renamed = { ...claims, email: 'ada@example.org', name: 'Ada L.' };
    assert.equal((await userOf(provider.accessToken(renamed))).id, user.id);
    const [updated] = await db.owner`SELECT email, name FROM ub.users WHERE id = ${user.id}`;
    assert.deepEqual({ ...updated }, { email: 'ada@example.org', name: 'Ada L.' });
    const [count] =
      await db.owner`SELECT count(*)::int AS n FROM ub.accounts WHERE account_id = ${claims['sub'] as string}`;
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
      // Not an anonymous call: the client knows it must log in again.
      assert.equal((await call('/api/rpc/hello', { token, body: {} })).status, 401, what);
    }
    // A few seconds of clock difference are allowed.
    const late = provider.accessToken({ ...claims, exp: now - 2 });
    assert.equal((await call('/api/rpc/list_my_projects', { token: late, body: {} })).status, 200);
  });

  test('an address the login server gave to another account: a user of its own here, not the one who had it', async () => {
    const first = person();
    const { id } = await userOf(provider.accessToken(first));
    const second = person({ email: first['email'] });
    const user = await userOf(provider.accessToken(second));
    assert.equal(user.email, first['email']);
    assert.notEqual(user.id, id);
    // The one who had it keeps what is theirs, without an address until they come back.
    const copy = async () =>
      ({ ...(await db.owner`SELECT email, email_verified AS "emailVerified" FROM ub.users WHERE id = ${id}`)[0] });
    assert.deepEqual(await copy(), { email: `${id}@external.placeholder.invalid`, emailVerified: false });
    const [sent] = await db.owner`SELECT ub.send_email_to_user(${id}, 'Hello', 'Hello') AS job`;
    assert.equal(sent!['job'], null);
    // Their token from before the change doesn't take it again.
    const before = provider.accessToken({ ...first, iat: Math.floor(Date.now() / 1000) - 60 });
    const answer = await call('/api/rpc/list_my_projects', { token: before, body: {} });
    assert.deepEqual([answer.status, (await answer.json()).error], [409, 'email_taken']);
    assert.equal((await userOf(provider.accessToken({ ...first, email: `new-${first['email']}` }))).id, id);
    assert.deepEqual(await copy(), { email: `new-${first['email']}`, emailVerified: true });
  });

  test("an address of a user who isn't the login server's: 409 email_taken", async () => {
    const claims = person();
    await db.owner`INSERT INTO ub.users (email, name, email_verified) VALUES (${claims['email'] as string}, '', true)`;
    const answer = await call('/api/rpc/list_my_projects', { token: provider.accessToken(claims), body: {} });
    assert.deepEqual([answer.status, (await answer.json()).error], [409, 'email_taken']);
  });

  test('a user deleted here who comes back: a new one, at once', async () => {
    const token = provider.accessToken(person());
    const { id } = await userOf(token);
    await db.owner`DELETE FROM ub.users WHERE id = ${id}`;
    const again = await userOf(token);
    assert.notEqual(again.id, id);
    assert.equal((await db.owner`SELECT 1 FROM ub.users WHERE id = ${again.id}`).length, 1);
  });

  test('no token: anonymous, as in default mode', async () => {
    assert.equal(await userOf(), null);
    assert.equal(await (await call('/api/rpc/hello', { body: { name: 'anon' } })).json(), 'Hello, anon!');
    // Without @public in its comment, a function needs a login.
    assert.equal((await call('/api/rpc/list_my_projects', { body: {} })).status, 401);
  });
});

test("back-channel logout: the logouts of this app's clients, not another app's", async () => {
  const claims = person();
  const token = provider.accessToken(claims);
  const accepted = async () => (await call('/api/rpc/list_my_projects', { token, body: {} })).status;
  const logout = async (aud: string) =>
    (
      await fetch(`http://localhost:${server.port}/api/auth/backchannel-logout`, {
        method: 'POST',
        body: new URLSearchParams({
          logout_token: provider.accessToken({ sub: claims['sub'], aud, events: { 'http://schemas.openid.net/event/backchannel-logout': {} } }),
        }),
      })
    ).status;
  assert.deepEqual([await logout('another-app'), await accepted()], [400, 200]);
  assert.deepEqual([await logout('demo-admin'), await accepted()], [200, 401]);
});

describe('roles from the token', () => {
  test('ub.has_role() reads the token: admin_overview for an admin only; the user has them', async () => {
    const admin = provider.accessToken(person({ realm_access: { roles: ['offline_access', 'admin', 'admin'] } }));
    assert.deepEqual((await userOf(admin)).roles, ['admin', 'offline_access']);
    assert.equal((await call('/api/rpc/admin_overview', { token: admin, body: {} })).status, 200);

    const user = provider.accessToken(person());
    assert.equal((await call('/api/rpc/admin_overview', { token: user, body: {} })).status, 403);
  });

});

test("without auth.external.roles-claim, the app's own roles, in ub.users.role: given and taken away at once", async () => {
  const { 'auth.external.roles-claim': _, ...env } = externalEnv();
  const own = await start({ env });
  try {
    // Whatever the token says.
    const token = provider.accessToken(person({ realm_access: { roles: ['admin'] } }));
    const get = async (path: string, init: RequestInit = {}) =>
      fetch(`http://localhost:${own.port}${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      });
    const user = async () => ((await (await get('/api/auth/get-session')).json()) as any).user;
    const overview = async () => (await get('/api/rpc/admin_overview', { method: 'POST', body: '{}' })).status;

    const { id, roles } = await user();
    assert.deepEqual(roles, ['user'], "a new user's, Better Auth's default");
    assert.equal(await overview(), 403);
    await db.owner`SELECT ub.grant_role(${id}, 'admin')`;
    assert.deepEqual((await user()).roles, ['admin', 'user']);
    assert.equal(await overview(), 200);
    await db.owner`SELECT ub.revoke_role(${id}, 'admin')`;
    assert.deepEqual((await user()).roles, ['user']);
    assert.equal(await overview(), 403);
  } finally {
    await own.close();
  }
});

test("default mode's auth endpoints answer 404, with or without a token", async () => {
  const token = provider.accessToken(person());
  for (const [path, body] of [
    ['/api/auth/sign-in/email', { email: 'a@example.com', password: 'x' }],
    ['/api/auth/sign-up/email', { email: 'a@example.com', password: 'x', name: '' }],
    ['/api/auth/sign-out', {}],
    ['/api/auth/providers/oidc/login', undefined],
    ['/api/auth/two-factor/enable', {}],
    ['/api/auth/sign-in/social', { provider: 'oidc' }],
    ['/api/auth/list-accounts', undefined],
  ] as const) {
    assert.equal((await call(path, { body })).status, 404, path);
    assert.equal((await call(path, { body, token })).status, 404, `${path} with a token`);
  }
});

test("the backend doesn't start when the login server can't be reached", async () => {
  await assert.rejects(
    start({
      env: { ...externalEnv(), 'auth.external.issuer': 'http://127.0.0.1:9/realms/none' },
    }),
    /can't read the login server's discovery document at http:\/\/127\.0\.0\.1:9\/realms\/none/,
  );
});

describe('the client, in the tabs of an app', () => {
  const APP = 'https://shop.example.com';
  type Answer = (form: URLSearchParams) => Response | Promise<Response>;
  type Person = ReturnType<typeof person>;
  const base = () => `http://localhost:${server.port}`;
  let address = '';
  const page = (to: string) => {
    const { origin, pathname, search, hash } = new URL(to, APP);
    address = pathname + search + hash;
    Object.assign(globalThis, { location: { origin, pathname, search, hash, assign: (url: string) => void left.push(url) } });
  };
  const left: string[] = [];
  const opened: { external: ExternalLogin }[] = [];

  let storage: ReturnType<typeof browserStorage>;

  beforeEach(() => {
    storage = browserStorage();
    Object.assign(globalThis, { history: { replaceState: (_state: unknown, _title: string, url: string) => page(url) } });
    page('/');
  });
  afterEach(async () => {
    storage.late = false;
    storage.tell();
    for (const client of opened.splice(0)) await client.external.logout(); // their timers
  });

  /** What the login server answers for this user's refresh token. */
  const tokens = (claims: Person, expiresIn = 300) =>
    Response.json({ access_token: provider.accessToken(claims), refresh_token: 'next', expires_in: expiresIn });
  const kept = () => `unobase.external.tokens ${base()}`;
  /** The user logged in in another tab. */
  const inAnotherTab = (who: Person | string, refreshToken: string | undefined = 'refresh'): string => {
    const accessToken = typeof who === 'string' ? who : provider.accessToken(who);
    localStorage.setItem(kept(), JSON.stringify({ accessToken, refreshToken, expiresAt: Date.now() + 300_000 }));
    return accessToken;
  };
  const keptToken = () => JSON.parse(localStorage.getItem(kept()) ?? 'null')?.accessToken;
  /** The app opened in a tab. `token`: what the login server's token endpoint answers; `called`: a SQL function's answer is on its way. */
  function tab({ token, called }: { token?: Answer; called?: () => void } = {}) {
    const client = createClient({
      backendUrl: base(),
      auth: 'external',
      fetch: async (input, init) => {
        if (token && String(input) === `${provider.issuer}/token`) return token(new URLSearchParams(String(init!.body)));
        const response = await fetch(input, init);
        if (String(input).includes('/api/rpc/')) called?.();
        return response;
      },
    });
    opened.push(client);
    return client;
  }
  /** The same, once the page's login is settled. */
  async function open(options?: Parameters<typeof tab>[0]) {
    const client = tab(options);
    await client.external.loginError();
    return client;
  }
  const projectsOf = async (claims: Person): Promise<string[]> =>
    (await (await call('/api/rpc/list_my_projects', { token: provider.accessToken(claims), body: {} })).json()).map((p: { name: string }) => p.name);

  test("a call refused: sent again with the same user's new token, never as another user who logged in meanwhile", async () => {
    const [ada, bob] = [person(), person()];
    // The backend refuses it before the client knows it is over.
    const over = { ...ada, exp: Math.floor(Date.now() / 1000) - 60 };

    inAnotherTab(ada);
    const answers = [tokens(over), tokens(ada)];
    const refreshed = await open({ token: () => answers.shift()! });
    await refreshed.rpc('create_project', { project_name: 'Refreshed here' });

    inAnotherTab(ada);
    const elsewhere = await open({ token: () => tokens(over), called: () => void inAnotherTab(ada) });
    await elsewhere.rpc('create_project', { project_name: 'Refreshed in another tab' });
    assert.deepEqual((await projectsOf(ada)).sort(), ['Refreshed here', 'Refreshed in another tab']);

    let bobs = '';
    inAnotherTab(ada);
    const changed = await open({ token: () => tokens(over), called: () => void (bobs ||= inAnotherTab(bob)) });
    await assert.rejects(changed.rpc('create_project', { project_name: "Ada's order" }), { status: 401 });
    assert.deepEqual(await projectsOf(bob), []);
    assert.equal(changed.token, bobs);
    assert.deepEqual(await changed.rpc('list_my_projects'), []);
  });

  test('a call that waits for a new token, while another user logs in: not theirs, and they stay logged in', async () => {
    const answers = [(user: Person) => tokens(user), () => Response.json({ error: 'invalid_grant' }, { status: 400 })];
    // The browser tells the tab of their login at once, or later.
    for (const [answer, late] of answers.flatMap((answer) => [[answer, false], [answer, true]] as const)) {
      const [ada, bob] = [person(), person()];
      inAnotherTab(ada);
      let bobs = '';
      let loaded = false;
      const client = await open({
        token: () => {
          if (!loaded) return tokens(ada, 1);
          bobs ||= inAnotherTab(bob);
          return answer(ada);
        },
      });
      loaded = true;
      storage.late = late;
      // Its token is over in a second: a new one first.
      await client.rpc('create_project', { project_name: "Ada's order" });
      assert.deepEqual([await projectsOf(ada), await projectsOf(bob)], [["Ada's order"], []]);
      assert.equal(keptToken(), bobs);
      storage.late = false;
      storage.tell();
      assert.equal(client.token, bobs);
      await opened.pop()!.external.logout();
    }
  });

  test('a call made while the page loads, another user logging in meanwhile: not theirs', async () => {
    const [ada, bob] = [person(), person()];
    inAnotherTab(ada);
    let bobs = '';
    const client = tab({
      token: () => {
        bobs ||= inAnotherTab(bob);
        return tokens(ada);
      },
    });
    await client.rpc('create_project', { project_name: "Ada's order" });
    assert.deepEqual([await projectsOf(ada), await projectsOf(bob)], [["Ada's order"], []]);
    assert.equal(client.token, bobs);
  });

  test('refused with no refresh token, the browser yet to tell of another login: that one stays', async () => {
    const [ada, bob] = [person(), person()];
    inAnotherTab({ ...ada, exp: Math.floor(Date.now() / 1000) - 60 }, '');
    let bobs = '';
    const client = await open({
      called: () => {
        storage.late = true;
        bobs ||= inAnotherTab(bob);
      },
    });
    await assert.rejects(client.rpc('create_project', { project_name: "Ada's order" }), { status: 401 });
    assert.deepEqual([keptToken(), await projectsOf(bob)], [bobs, []]);
  });

  test("tokens that don't say whose they are: never taken for one user's", async () => {
    let calls = 0;
    inAnotherTab('opaque');
    const client = await open({
      token: () => Response.json({ access_token: 'opaque', refresh_token: 'next', expires_in: 300 }),
      called: () => {
        calls++;
        inAnotherTab('opaque-too');
      },
    });
    await assert.rejects(client.rpc('list_my_projects'), { status: 401 });
    assert.equal(calls, 1);
  });

  test('another user logs in in another tab: the app is told that its own is logged out, and can ask who is there', async () => {
    const [ada, bob] = [person(), person()];
    const client = await open({ token: () => tokens(ada) });
    const told: (string | null)[] = [];
    client.onLoggedOut(async () => told.push((await client.external.user())?.email ?? null));
    inAnotherTab(ada); // nobody was logged in
    inAnotherTab(ada); // their new token
    assert.equal((await client.external.user())?.email, ada['email']);
    assert.deepEqual(told, []);

    inAnotherTab(bob);
    for (let i = 0; i < 100 && told.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(told, [bob['email']]);
  });

  test('a login that fails on the way back: loginError() says why, and who was logged in still is', async () => {
    /** To the login server and back, with a code it refuses: the tests' takes only its own client. */
    const comeBack = async () => {
      provider.next({ sub: randomUUID() });
      page('/orders?page=2');
      const client = await open({ token: () => tokens(person()) });
      void client.external.login();
      while (left.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
      page((await fetch(left.pop()!, { redirect: 'manual' })).headers.get('location')!);
    };
    await comeBack();
    const refused = await open();
    assert.deepEqual(await refused.external.loginError(), { code: 'invalid_grant', message: 'The login server refused the login' });
    assert.equal(await refused.external.user(), null);
    assert.equal(address, '/orders?page=2');

    await comeBack();
    const ada = person();
    inAnotherTab(ada);
    const down = await open({
      token: (form) => {
        if (form.get('grant_type') === 'refresh_token') return tokens(ada);
        throw new TypeError('fetch failed');
      },
    });
    assert.deepEqual(await down.external.loginError(), { code: 'login_failed', message: 'fetch failed' });
    assert.equal((await down.external.user())?.email, ada['email']);
  });
});

describe('realtime with short tokens', () => {
  test('a socket takes a new token of the same user and keeps going; another user’s closes it', async () => {
    const claims = person();
    const ws = new WebSocket(`ws://localhost:${server.port}/api/realtime/socket`);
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

  test("the token expired, and a slow database didn't check the next one yet: not closed as logged out, so the app comes back", { timeout: 20_000 }, async () => {
    const claims = person();
    // Accepted for 5 seconds after its end: 2 are left.
    const end = Math.floor(Date.now() / 1000) - 2;
    const socket = await openSocket(server.port, { token: provider.accessToken({ ...claims, exp: end }) });
    assert.equal(socket.ready.type, 'ready');
    await db.owner.begin(async (sql) => {
      await sql`LOCK TABLE ub.accounts`;
      socket.send({ type: 'auth', token: provider.accessToken(claims) });
      await sleep((end + 6) * 1000 - Date.now());
      await server.realtime.recheckAll();
      assert.equal((await socket.closed).code, 1011);
    });
  });
});
