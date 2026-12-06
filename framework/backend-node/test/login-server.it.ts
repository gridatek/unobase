/**
 * The login server (docs/login-server.md): a Unobase app signs tokens for the company's other apps, and an app in
 * external mode (docs/external-auth.md), on its own database, accepts them. The browser's part (redirects, the session
 * cookie) is played by hand. Needs Docker.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { after, before, describe, test } from 'node:test';

import { type RunningServer, start } from '../src/server.ts';
import { type Database, startDatabase } from './support.ts';

const PASSWORD = 'correct-horse-battery';
const APP = 'http://localhost:10108';
const REDIRECT = `${APP}/`;
const CLIENT = 'shop';
/** The shop's API: an absolute URI, as the login server's audiences are. */
const AUDIENCE = 'https://shop.example.com/api';

let db: Database;
let appDb: Database;
let server: RunningServer;
let app: RunningServer;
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
  appDb = await startDatabase();
  const port = await freePort();
  base = `http://localhost:${port}`;
  server = await start({
    env: { ...db.env(), UB_BACKEND_PORT: String(port), UB_BACKEND_URL: base, UB_AUTH_LOGIN_SERVER: 'true' },
    handleSignals: false,
  });
  await db.owner`SELECT ub_auth.register_client(${CLIENT}, 'Shop', ${[REDIRECT]}, ${[REDIRECT]}, ${AUDIENCE})`;
  // The shop's backend: external mode, its login server the one above.
  app = await start({
    env: {
      ...appDb.env(),
      UB_AUTH_MODE: 'external',
      UB_AUTH_ISSUER: `${base}/auth`,
      UB_AUTH_AUDIENCE: AUDIENCE,
      UB_AUTH_CLIENT_ID: CLIENT,
      UB_AUTH_ROLES_CLAIM: 'roles',
      UB_AUTH_SCOPE: 'openid email profile offline_access',
    },
    handleSignals: false,
  });
});

after(async () => {
  await app?.close();
  await server?.close();
  await Promise.all([db?.stop(), appDb?.stop()]);
});

type TestResponse = Omit<Response, 'json'> & { json(): Promise<any> };

async function signup(): Promise<{ id: string; email: string; token: string }> {
  const email = `login-${randomUUID()}@example.com`;
  const response = await fetch(`${base}/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  assert.equal(response.status, 201);
  const body = (await response.json()) as { user: { id: string }; token: string };
  return { id: body.user.id, email, token: body.token };
}

/** An authorization request, as the app's client makes it (authorization code with PKCE). */
function authorizeUrl(verifier: string, extra: Record<string, string> = {}): string {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: CLIENT,
    redirect_uri: REDIRECT,
    scope: 'openid email profile offline_access',
    state: 'state-1',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    resource: AUDIENCE,
    ...extra,
  });
  return `${base}/auth/oauth2/authorize?${query}`;
}

/** The browser going to a page of the login server, with its session cookie (or none). */
function browse(url: string, session?: string): Promise<TestResponse> {
  const headers: Record<string, string> = { Accept: 'text/html', 'Sec-Fetch-Mode': 'navigate' };
  if (session) headers['Cookie'] = `unobase_session=${session}`;
  return fetch(url, { redirect: 'manual', headers }) as Promise<TestResponse>;
}

function token(form: Record<string, string>): Promise<TestResponse> {
  return fetch(`${base}/auth/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: APP },
    body: new URLSearchParams(form),
  }) as Promise<TestResponse>;
}

function claims(jwt: string): Record<string, any> {
  return JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString());
}

/** Logged in at the login server, through the app's whole login: its tokens. */
async function loginThroughApp(
  session: string,
): Promise<{ access_token: string; id_token: string; refresh_token: string }> {
  const verifier = randomBytes(32).toString('base64url');
  const back = await browse(authorizeUrl(verifier), session);
  assert.equal(back.status, 302);
  const location = new URL(back.headers.get('location')!);
  assert.equal(`${location.origin}${location.pathname}`, REDIRECT);
  assert.equal(location.searchParams.get('state'), 'state-1');
  const answer = await token({
    grant_type: 'authorization_code',
    code: location.searchParams.get('code')!,
    code_verifier: verifier,
    client_id: CLIENT,
    redirect_uri: REDIRECT,
    resource: AUDIENCE,
  });
  assert.equal(answer.status, 200);
  assert.equal(answer.headers.get('access-control-allow-origin'), '*');
  return answer.json();
}

describe('the login server', () => {
  test('its signing key exists from startup: logins at once all get tokens signed with it', async () => {
    const [before] = await db.owner`SELECT count(*)::int AS n FROM ub_auth.jwks`;
    assert.equal(before!.n, 1);
    const users = await Promise.all([signup(), signup(), signup()]);
    const tokens = await Promise.all(users.map((user) => loginThroughApp(user.token)));
    const kids = tokens.map((t) => JSON.parse(Buffer.from(t.access_token.split('.')[0]!, 'base64url').toString()).kid);
    assert.equal(new Set(kids).size, 1);
    const [after] = await db.owner`SELECT count(*)::int AS n FROM ub_auth.jwks`;
    assert.equal(after!.n, 1);
  });

  test('discovery: its endpoints under /auth, open to apps on other origins', async () => {
    const response = await fetch(`${base}/auth/.well-known/openid-configuration`, { headers: { Origin: APP } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    const document = (await response.json()) as Record<string, string>;
    assert.equal(document['issuer'], `${base}/auth`);
    assert.equal(document['authorization_endpoint'], `${base}/auth/oauth2/authorize`);
    assert.equal(document['token_endpoint'], `${base}/auth/oauth2/token`);
    assert.equal(document['jwks_uri'], `${base}/auth/jwks`);
    assert.equal(document['end_session_endpoint'], `${base}/auth/oauth2/end-session`);
    const keys = (await (await fetch(document['jwks_uri']!)).json()) as { keys: { kty: string }[] };
    assert.equal(keys.keys[0].kty, 'RSA');
  });

  test('not logged in: the authorize endpoint sends the browser to the login page', async () => {
    const response = await browse(authorizeUrl('v'.repeat(43)));
    assert.equal(response.status, 302);
    const location = new URL(response.headers.get('location')!);
    assert.equal(`${location.origin}${location.pathname}`, 'http://localhost:10100/login');
    assert.equal(location.searchParams.get('client_id'), CLIENT);
    assert.ok(location.searchParams.get('sig'));
  });

  test('logged in: a code, then tokens the app accepts, with the address and the roles', async () => {
    const user = await signup();
    await db.owner`SELECT ub_auth.grant_role(${user.id}, 'admin')`;
    const tokens = await loginThroughApp(user.token);

    const access = claims(tokens.access_token);
    assert.equal(access.iss, `${base}/auth`);
    assert.ok([access.aud].flat().includes(AUDIENCE));
    assert.equal(access.email, user.email);
    assert.deepEqual(access.roles, ['admin']);
    assert.ok(access.exp - access.iat <= 300);

    // The shop's backend: its own copy of the user, the role from the token.
    const me = await fetch(`http://localhost:${app.port}/auth/me`, {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });
    assert.equal(me.status, 200);
    const shopUser = (await me.json()) as { email: string; roles: string[] };
    assert.equal(shopUser.email, user.email);
    assert.deepEqual(shopUser.roles, ['admin']);
    assert.equal(
      (
        await fetch(`http://localhost:${app.port}/rpc/admin_overview`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${tokens.access_token}`, 'Content-Type': 'application/json' },
          body: '{}',
        })
      ).status,
      200,
    );

    // A refresh: a new access token.
    const refreshed = await token({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: CLIENT,
    });
    assert.equal(refreshed.status, 200);
    assert.equal(claims((await refreshed.json()).access_token).email, user.email);
  });

  test('refused: another redirect URI, a wrong PKCE verifier, an API the app is not registered for', async () => {
    const user = await signup();
    const verifier = randomBytes(32).toString('base64url');

    const elsewhere = await browse(authorizeUrl(verifier, { redirect_uri: 'http://localhost:10108/evil' }), user.token);
    assert.ok(!(elsewhere.headers.get('location') ?? '').startsWith('http://localhost:10108/evil'));

    const back = await browse(authorizeUrl(verifier), user.token);
    const code = new URL(back.headers.get('location')!).searchParams.get('code')!;
    const wrong = await token({
      grant_type: 'authorization_code',
      code,
      code_verifier: randomBytes(32).toString('base64url'),
      client_id: CLIENT,
      redirect_uri: REDIRECT,
      resource: AUDIENCE,
    });
    assert.equal(wrong.status, 400);

    const other = await browse(authorizeUrl(verifier, { resource: 'https://billing.example.com/api' }), user.token);
    const otherLocation = new URL(other.headers.get('location') ?? `${base}/`);
    assert.equal(otherLocation.searchParams.get('code'), null);
  });

  test('logging out: the login server session ends and the refresh tokens stop working', async () => {
    const user = await signup();
    const tokens = await loginThroughApp(user.token);
    const query = new URLSearchParams({
      id_token_hint: tokens.id_token,
      post_logout_redirect_uri: REDIRECT,
      client_id: CLIENT,
    });
    const out = await browse(`${base}/auth/oauth2/end-session?${query}`, user.token);
    assert.equal(out.status, 302);
    assert.equal(out.headers.get('location'), REDIRECT);

    const me = await fetch(`${base}/auth/me`, { headers: { Authorization: `Bearer ${user.token}` } });
    assert.equal(me.status, 401);
    const refreshed = await token({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: CLIENT,
    });
    assert.equal(refreshed.status, 400);
  });

  test('ub_auth.disable_client: no more logins or refreshes for that app', async () => {
    await db.owner`SELECT ub_auth.register_client('kiosk', 'Kiosk', ${[REDIRECT]}, ${[]}, ${AUDIENCE})`;
    const user = await signup();
    const verifier = randomBytes(32).toString('base64url');
    const ok = await browse(authorizeUrl(verifier, { client_id: 'kiosk' }), user.token);
    assert.ok(new URL(ok.headers.get('location')!).searchParams.get('code'));

    await db.owner`SELECT ub_auth.disable_client('kiosk')`;
    const refused = await browse(authorizeUrl(verifier, { client_id: 'kiosk' }), user.token);
    assert.equal(new URL(refused.headers.get('location') ?? `${base}/`).searchParams.get('code'), null);
    await assert.rejects(db.owner`SELECT ub_auth.disable_client('nobody')`, /No client nobody/);
    await assert.rejects(
      db.owner`SELECT ub_auth.register_client('bad id!', 'Bad', ${[REDIRECT]}, ${[]}, ${AUDIENCE})`,
      /client id is letters/,
    );
    await assert.rejects(
      db.owner`SELECT ub_auth.register_client('bad', 'Bad', ${[REDIRECT]}, ${[]}, 'shop-api')`,
      /an absolute URI/,
    );
  });
});

test('without UB_AUTH_LOGIN_SERVER: none of it', async () => {
  const plain = await start({ env: db.env(), handleSignals: false });
  try {
    for (const path of ['/auth/.well-known/openid-configuration', '/auth/oauth2/authorize', '/auth/jwks']) {
      assert.equal((await fetch(`http://localhost:${plain.port}${path}`)).status, 404, path);
    }
  } finally {
    await plain.close();
  }
});
