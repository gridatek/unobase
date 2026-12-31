/**
 * The login server (docs/auth/login-server.md): a Unobase app signs tokens for the company's other apps, and an app in
 * external mode (docs/auth/external-auth.md), on its own database, accepts them. The browser's part (redirects, the session
 * cookie) is played by hand. Needs Docker.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';

import { type Database, frontendSettings, openSocket, type RunningServer, start, startDatabase } from '@unobase/testing';

import { totp } from './totp.ts';

const PASSWORD = 'correct-horse-battery';
const APP = 'http://localhost:10108';
const REDIRECT = `${APP}/`;
const CLIENT = 'shop';
/** The shop's API: an absolute URI, as the login server's audiences are. */
const AUDIENCE = 'https://shop.example.com/api';
/** An app of another company: not trusted, so its users see the consent page. */
const PARTNER = 'partner';
const PARTNER_AUDIENCE = 'https://partner.example.com/api';
const LOGIN_APP = 'http://localhost:10100';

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
    env: {
      ...db.env(),
      'apps.api.port': String(port),
      'apps.api.url': base,
      'auth.login-server': 'true',
      'auth.two-factor.enabled': 'true',
      'auth.two-factor.issuer': 'Accounts',
      'auth.two-factor.required-roles': 'accountant',
    },
  });
  await db.owner`SELECT ub.register_client(${CLIENT}, 'Shop', ${[REDIRECT]}, ${[REDIRECT]}, ${AUDIENCE})`;
  // The shop's backend: external mode, its login server the one above.
  app = await start({
    env: {
      ...appDb.env(),
      'auth.mode': 'external',
      'auth.external.issuer': `${base}/api/auth`,
      'auth.external.audience': AUDIENCE,
      'auth.external.client-id': CLIENT,
      ...frontendSettings('dashboard', 'https://admin.example.com', 'shop-admin'),
      'auth.external.scope': 'openid email profile offline_access',
    },
  });
  // Now that the shop's backend listens: where it hears that a session ended (back-channel logout).
  await db.owner`
    SELECT ub.register_client(${CLIENT}, 'Shop', ${[REDIRECT]}, ${[REDIRECT]}, ${AUDIENCE},
                                   backchannel_logout_uri => ${`http://localhost:${app.port}/api/auth/backchannel-logout`})`;
  await db.owner`
    SELECT ub.register_client(${PARTNER}, 'Partner', ${[REDIRECT]}, ${[REDIRECT]}, ${PARTNER_AUDIENCE}, false)`;
});

after(async () => {
  await app?.close();
  await server?.close();
  await Promise.all([db?.stop(), appDb?.stop()]);
});

type TestResponse = Omit<Response, 'json'> & { json(): Promise<any> };

/** A new user, and their session as Better Auth signs it: for the cookie, or as a Bearer token. */
async function signup(): Promise<{ id: string; email: string; token: string }> {
  const email = `login-${randomUUID()}@example.com`;
  const response = await fetch(`${base}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: LOGIN_APP },
    body: JSON.stringify({ email, password: PASSWORD, name: '' }),
  });
  assert.equal(response.status, 200);
  const { user } = (await response.json()) as { user: { id: string } };
  return { id: user.id, email, token: response.headers.get('set-auth-token')! };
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
  return `${base}/api/auth/oauth2/authorize?${query}`;
}

/** The browser going to a page of the login server, with its session cookie (or none). */
function browse(url: string, session?: string): Promise<TestResponse> {
  const headers: Record<string, string> = { Accept: 'text/html', 'Sec-Fetch-Mode': 'navigate' };
  if (session) headers['Cookie'] = `unobase_session=${session}`;
  return fetch(url, { redirect: 'manual', headers }) as Promise<TestResponse>;
}

function token(form: Record<string, string>, cookie?: string): Promise<TestResponse> {
  return fetch(`${base}/api/auth/oauth2/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Origin: APP,
      ...(cookie && { Cookie: `unobase_session=${cookie}` }),
    },
    body: new URLSearchParams(form),
  }) as Promise<TestResponse>;
}

function claims(jwt: string): Record<string, any> {
  return JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString());
}

type Tokens = { access_token: string; id_token: string; refresh_token: string };

/** Logged in at the login server, through the app's whole login: its tokens. */
async function loginThroughApp(session: string): Promise<Tokens> {
  const verifier = randomBytes(32).toString('base64url');
  const back = await browse(authorizeUrl(verifier), session);
  assert.equal(back.status, 302);
  return exchange(back.headers.get('location')!, verifier);
}

/** The app's page the login came back to (`?code=…`): the code for the tokens. */
async function exchange(url: string, verifier: string, client = CLIENT, resource = AUDIENCE): Promise<Tokens> {
  const location = new URL(url);
  assert.equal(`${location.origin}${location.pathname}`, REDIRECT);
  assert.equal(location.searchParams.get('state'), 'state-1');
  const answer = await token({
    grant_type: 'authorization_code',
    code: location.searchParams.get('code')!,
    code_verifier: verifier,
    client_id: client,
    redirect_uri: REDIRECT,
    resource,
  });
  assert.equal(answer.status, 200);
  assert.equal(answer.headers.get('access-control-allow-origin'), '*');
  return answer.json();
}

/** A call of the login server's own frontend, with its session cookie. */
function frontend(method: string, path: string, session: string, body?: unknown): Promise<TestResponse> {
  return fetch(`${base}${path}`, {
    method,
    headers: {
      Cookie: `unobase_session=${session}`,
      Origin: LOGIN_APP,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }) as Promise<TestResponse>;
}

/** The shop's backend, with an access token. */
function shop(path: string, accessToken: string): Promise<TestResponse> {
  return fetch(`http://localhost:${app.port}${path}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  }) as Promise<TestResponse>;
}
/** 200, or 401 once the shop refuses the token. */
const shopAccepts = async (accessToken: string) =>
  (
    await fetch(`http://localhost:${app.port}/api/rpc/list_my_projects`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: '{}',
    })
  ).status;

/** What the user allowed, as Better Auth's client lists it. */
const consentsOf = async (session: string) =>
  (await (await frontend('GET', '/api/auth/oauth2/get-consents', session)).json()) as {
    id: string;
    clientId: string;
    scopes: string[];
  }[];
async function takeBack(session: string, client: string): Promise<void> {
  const consent = (await consentsOf(session)).find((c) => c.clientId === client)!;
  assert.equal((await frontend('POST', '/api/auth/oauth2/delete-consent', session, { id: consent.id })).status, 200);
}

describe('the login server', () => {
  test('its signing key exists from startup: logins at once all get tokens signed with it', async () => {
    const [before] = await db.owner`SELECT count(*)::int AS n FROM ub.jwks`;
    assert.equal(before!.n, 1);
    const users = await Promise.all([signup(), signup(), signup()]);
    const tokens = await Promise.all(users.map((user) => loginThroughApp(user.token)));
    const kids = tokens.map((t) => JSON.parse(Buffer.from(t.access_token.split('.')[0]!, 'base64url').toString()).kid);
    assert.equal(new Set(kids).size, 1);
    const [after] = await db.owner`SELECT count(*)::int AS n FROM ub.jwks`;
    assert.equal(after!.n, 1);
  });

  test('discovery: its endpoints under /api/auth, open to apps on other origins', async () => {
    const response = await fetch(`${base}/api/auth/.well-known/openid-configuration`, { headers: { Origin: APP } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.match(response.headers.get('cache-control')!, /^public, max-age=/);
    const document = (await response.json()) as Record<string, string>;
    assert.equal(document['issuer'], `${base}/api/auth`);
    assert.equal(document['authorization_endpoint'], `${base}/api/auth/oauth2/authorize`);
    assert.equal(document['token_endpoint'], `${base}/api/auth/oauth2/token`);
    assert.equal(document['jwks_uri'], `${base}/api/auth/jwks`);
    assert.equal(document['end_session_endpoint'], `${base}/api/auth/oauth2/end-session`);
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

  test("logged in: a code, then tokens the app accepts, with the address and no roles: each app has its own", async () => {
    const user = await signup();
    await db.owner`SELECT ub.grant_role(${user.id}, 'admin')`;
    const tokens = await loginThroughApp(user.token);

    const access = claims(tokens.access_token);
    assert.equal(access.iss, `${base}/api/auth`);
    assert.ok([access.aud].flat().includes(AUDIENCE));
    assert.equal(access.email, user.email);
    assert.equal('roles' in access, false);
    assert.ok(access.exp - access.iat <= 300);

    // The shop's backend: its own copy of the user, whose role there is the shop's to give.
    const shopUser = async () => (await (await shop('/api/auth/get-session', tokens.access_token)).json()).user;
    const { id, email, roles } = await shopUser();
    assert.deepEqual([email, roles], [user.email, ['user']]);
    await appDb.owner`SELECT ub.grant_role(${id}, 'admin')`;
    assert.deepEqual((await shopUser()).roles, ['admin', 'user']);

    // A refresh: a new access token.
    const refreshed = await token({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: CLIENT,
    });
    assert.equal(refreshed.status, 200);
    assert.equal(claims((await refreshed.json()).access_token).email, user.email);
  });

  test('the token endpoint uses the grant even when the browser sends a session cookie', async () => {
    const user = await signup();
    const browser = await signup();
    const verifier = randomBytes(32).toString('base64url');
    const back = await browse(authorizeUrl(verifier), user.token);
    const response = await token({
      grant_type: 'authorization_code',
      code: new URL(back.headers.get('location')!).searchParams.get('code')!,
      code_verifier: verifier,
      client_id: CLIENT,
      redirect_uri: REDIRECT,
      resource: AUDIENCE,
    }, browser.token);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-credentials'), null);
    assert.equal(response.headers.get('set-cookie'), null);
    assert.equal(claims((await response.json()).access_token).email, user.email);
  });

  test("an app's second client (its admin page): tokens for the same API, cut at once by a logout too", async () => {
    await db.owner`
      SELECT ub.register_client('shop-admin', 'Shop admin', ${[REDIRECT]}, ${[REDIRECT]}, ${AUDIENCE},
                                     backchannel_logout_uri => ${`http://localhost:${app.port}/api/auth/backchannel-logout`})`;
    const user = await signup();
    const verifier = randomBytes(32).toString('base64url');
    const back = await browse(authorizeUrl(verifier, { client_id: 'shop-admin' }), user.token);
    assert.equal(back.status, 302);
    const tokens = await exchange(back.headers.get('location')!, verifier, 'shop-admin');
    assert.equal(await shopAccepts(tokens.access_token), 200);
    await frontend('POST', '/api/auth/sign-out', user.token, {});
    assert.equal(await shopAccepts(tokens.access_token), 401);
  });

  test('the tokens say what the app asked for: without email and profile, neither the address nor the name', async () => {
    const user = await signup();
    const asking = async (scope: string) => {
      const verifier = randomBytes(32).toString('base64url');
      const back = await browse(authorizeUrl(verifier, { scope }), user.token);
      const { access_token } = await exchange(back.headers.get('location')!, verifier);
      return ['email', 'email_verified', 'name'].filter((claim) => claim in claims(access_token));
    };
    assert.deepEqual(await asking('openid'), []);
    assert.deepEqual(await asking('openid email'), ['email', 'email_verified']);
    assert.deepEqual(await asking('openid profile'), ['name']);
  });

  test("a role that requires two-factor: into no app without it; set up on the login page, back to the app", async () => {
    const user = await signup();
    await db.owner`UPDATE ub.users SET role = 'accountant', email_verified = true WHERE id = ${user.id}`;
    const verifier = randomBytes(32).toString('base64url');
    const toLoginPage = (url: string) => {
      const page = new URL(url);
      assert.equal(`${page.origin}${page.pathname}`, `${LOGIN_APP}/login`);
      return page.search.slice(1);
    };
    // Logged in already; and logging in for the app, on another browser.
    const asked = toLoginPage((await browse(authorizeUrl(verifier), user.token)).headers.get('location')!);
    const login = await frontend('POST', '/api/auth/sign-in/email', '', { email: user.email, password: PASSWORD, oauth_query: asked });
    const oauth_query = toLoginPage((await login.json()).url);
    const session = login.headers.get('set-auth-token')!;
    assert.equal((await frontend('POST', '/api/auth/oauth2/continue', session, { selected: true, oauth_query })).status, 403);

    const enabled = await frontend('POST', '/api/auth/two-factor/enable', session, { password: PASSWORD });
    const secret = new URL((await enabled.json()).totpURI).searchParams.get('secret')!;
    const verified = await frontend('POST', '/api/auth/two-factor/verify-totp', session, { code: totp(secret), oauth_query });
    const tokens = await exchange((await verified.json()).url, verifier);
    assert.equal(await shopAccepts(tokens.access_token), 200);
  });

  test("a refresh sent twice (the page reloaded before its answer): the same answer, and the user's other devices stay", async () => {
    const user = await signup();
    const [laptop, phone] = [await loginThroughApp(user.token), await loginThroughApp(user.token)];
    const refresh = async ({ refresh_token }: Tokens) => {
      const answer = await token({ grant_type: 'refresh_token', refresh_token, client_id: CLIENT, resource: AUDIENCE });
      assert.equal(answer.status, 200);
      return (await answer.json()) as Tokens;
    };
    const next = await refresh(laptop);
    assert.equal((await refresh(laptop)).refresh_token, next.refresh_token);
    await refresh(next);
    await refresh(phone);
  });

  test('back-channel logout: logging out at the login server cuts the app at once, open connections included', async () => {
    const user = await signup();
    const tokens = await loginThroughApp(user.token);
    assert.equal(await shopAccepts(tokens.access_token), 200);
    const socket = await openSocket(app.port, { token: tokens.access_token });
    assert.equal(socket.ready.type, 'ready');

    assert.equal((await frontend('POST', '/api/auth/sign-out', user.token, {})).status, 200);
    // Long before the token expires (5 minutes) or the connection's next check (30 seconds).
    assert.equal(await shopAccepts(tokens.access_token), 401);
    const closed = await Promise.race([socket.closed, new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000))]);
    assert.equal(closed?.code, 4401);
    const [row] =
      await appDb.owner`SELECT count(*)::int AS n FROM ub.ended_sessions WHERE sid = ${claims(tokens.access_token).sid}`;
    assert.equal(row!.n, 1);
  });

  test('a banned user: out of every app at once, and no app logs them in again', async () => {
    const user = await signup();
    const tokens = await loginThroughApp(user.token);
    assert.equal(await shopAccepts(tokens.access_token), 200);
    const staff = await signup();
    await db.owner`SELECT ub.grant_role(${staff.id}, 'admin')`;
    assert.equal((await frontend('POST', '/api/auth/admin/ban-user', staff.token, { userId: user.id })).status, 200);
    assert.equal(await shopAccepts(tokens.access_token), 401);
    const refreshed = await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: CLIENT });
    assert.equal(refreshed.status, 400);
    const page = await browse(authorizeUrl(randomBytes(32).toString('base64url')), user.token);
    assert.equal(new URL(page.headers.get('location')!, base).pathname, '/login');
  });

  test('back-channel logout: anything but a logout token for this app is refused', async () => {
    const user = await signup();
    const tokens = await loginThroughApp(user.token);
    for (const logoutToken of ['', 'not-a-jwt', tokens.access_token, tokens.id_token]) {
      const response = await fetch(`http://localhost:${app.port}/api/auth/backchannel-logout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ logout_token: logoutToken }),
      });
      assert.equal(response.status, 400, logoutToken.slice(0, 20));
    }
    // Over apps.<name>.max-body-size-kb: here, and at the login server's own endpoint.
    for (const url of [`http://localhost:${app.port}/api/auth/backchannel-logout`, `${base}/api/auth/oauth2/token`]) {
      const response = await fetch(url, { method: 'POST', body: new URLSearchParams({ logout_token: 'x'.repeat(1024 * 1024) }) });
      assert.deepEqual([response.status, ((await response.json()) as { error: string }).error], [413, 'payload_too_large'], url);
    }
    assert.equal(await shopAccepts(tokens.access_token), 200);
  });

  test("an app of another company: the consent page once, the user's list, taking it back", async () => {
    const user = await signup();
    const partnerUrl = (verifier: string) =>
      authorizeUrl(verifier, { client_id: PARTNER, resource: PARTNER_AUDIENCE, scope: 'openid email offline_access' });

    // To the consent page, with the request signed.
    const verifier = randomBytes(32).toString('base64url');
    const asked = await browse(partnerUrl(verifier), user.token);
    assert.equal(asked.status, 302);
    const page = new URL(asked.headers.get('location')!);
    assert.equal(`${page.origin}${page.pathname}`, `${LOGIN_APP}/consent`);
    assert.equal(page.searchParams.get('client_id'), PARTNER);
    assert.ok(page.searchParams.get('sig'));
    const app = await frontend('GET', `/api/auth/oauth2/public-client?client_id=${PARTNER}`, user.token);
    assert.equal((await app.json()).client_name, 'Partner');

    // Allowed: back to the app with a code; its tokens carry no roles.
    const oauthQuery = page.search.slice(1);
    const allowed = await frontend('POST', '/api/auth/oauth2/consent', user.token, {
      accept: true,
      oauth_query: oauthQuery,
    });
    assert.equal(allowed.status, 200);
    const tokens = await exchange((await allowed.json()).url, verifier, PARTNER, PARTNER_AUDIENCE);
    assert.equal(claims(tokens.access_token).email, user.email);

    // Not asked again.
    const again = await browse(partnerUrl(randomBytes(32).toString('base64url')), user.token);
    assert.ok(new URL(again.headers.get('location')!).searchParams.get('code'));

    // The user's list, then taken back: asked again, the refresh token dead.
    const list = await consentsOf(user.token);
    assert.deepEqual(list.map((c) => c.clientId), [PARTNER]);
    assert.deepEqual([...list[0]!.scopes].sort(), ['email', 'offline_access', 'openid']);
    // Only by the user who gave it.
    const other = await signup();
    assert.notEqual((await frontend('POST', '/api/auth/oauth2/delete-consent', other.token, { id: list[0]!.id })).status, 200);
    // Nor with what a page's scripts read of their session, which opens nothing.
    const named = await fetch(`${base}/api/auth/oauth2/delete-consent`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${user.token.split('.')[0]}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: list[0]!.id }),
    });
    assert.equal(named.status, 401);
    assert.equal((await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: PARTNER })).status, 200);
    await takeBack(user.token, PARTNER);
    assert.deepEqual(await consentsOf(user.token), []);
    const asksAgain = await browse(partnerUrl(randomBytes(32).toString('base64url')), user.token);
    assert.equal(new URL(asksAgain.headers.get('location')!).pathname, '/consent');
    const refreshed = await token({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: PARTNER,
    });
    assert.equal(refreshed.status, 400);
  });

  test("taking an app's access back tells it at once (back-channel logout): its open session ends there", async () => {
    // The shop, for this test an app of another company (its users allow it first), with its back-channel logout.
    const backchannel = `http://localhost:${app.port}/api/auth/backchannel-logout`;
    const register = (trusted: boolean) => db.owner`
      SELECT ub.register_client(${CLIENT}, 'Shop', ${[REDIRECT]}, ${[REDIRECT]}, ${AUDIENCE}, ${trusted}, ${backchannel})`;
    await register(false);
    try {
      const user = await signup();
      const verifier = randomBytes(32).toString('base64url');
      const page = new URL((await browse(authorizeUrl(verifier), user.token)).headers.get('location')!);
      assert.equal(page.pathname, '/consent');
      const allowed = await frontend('POST', '/api/auth/oauth2/consent', user.token, {
        accept: true,
        oauth_query: page.search.slice(1),
      });
      const tokens = await exchange((await allowed.json()).url, verifier);
      assert.equal(await shopAccepts(tokens.access_token), 200);

      await takeBack(user.token, CLIENT);
      // At once, not when its token expires: the shop refuses it.
      assert.equal(await shopAccepts(tokens.access_token), 401);
      // The user's session on the login server goes on.
      assert.equal((await (await frontend('GET', '/api/auth/get-session', user.token)).json()).user.id, user.id);
    } finally {
      await register(true);
    }
  });

  test("an app without back-channel logout: a shorter token lifetime, its API's (register_client's access_token_seconds)", async () => {
    const audience = 'https://kiosk.example.com/api';
    await db.owner`
      SELECT ub.register_client('short', 'Short', ${[REDIRECT]}, ${[]}, ${audience}, access_token_seconds => 60)`;
    const user = await signup();
    const verifier = randomBytes(32).toString('base64url');
    const back = await browse(authorizeUrl(verifier, { client_id: 'short', resource: audience }), user.token);
    const access = claims((await exchange(back.headers.get('location')!, verifier, 'short', audience)).access_token);
    assert.equal(access.exp - access.iat, 60);
    // Never longer than the login server's 5 minutes, never under 10 seconds.
    for (const seconds of [301, 9]) {
      await assert.rejects(
        db.owner`
          SELECT ub.register_client('short', 'Short', ${[REDIRECT]}, ${[]}, ${audience}, access_token_seconds => ${seconds})`,
        /access_token_seconds is from 10 to 300/,
      );
    }
  });

  test('an app of another company, refused on the consent page: back to it with access_denied', async () => {
    const user = await signup();
    const asked = await browse(
      authorizeUrl(randomBytes(32).toString('base64url'), { client_id: PARTNER, resource: PARTNER_AUDIENCE }),
      user.token,
    );
    const oauthQuery = new URL(asked.headers.get('location')!).search.slice(1);
    const refused = await frontend('POST', '/api/auth/oauth2/consent', user.token, {
      accept: false,
      oauth_query: oauthQuery,
    });
    const back = new URL((await refused.json()).url);
    assert.equal(`${back.origin}${back.pathname}`, REDIRECT);
    assert.equal(back.searchParams.get('error'), 'access_denied');
    assert.equal(back.searchParams.get('code'), null);
    assert.deepEqual(await consentsOf(user.token), []);
  });

  test("the company's own apps aren't on the consent list", async () => {
    const user = await signup();
    await loginThroughApp(user.token);
    assert.deepEqual(await consentsOf(user.token), []);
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

  test('http:// redirect URIs: to this machine only, in the local environment only, dev mode or not', async () => {
    const audience = 'https://redirects.example.com/api';
    const uris = ['http://localhost:10108/', 'http://127.0.0.1:10108/', 'http://shop.example.com/', 'https://shop.example.com/'];
    for (const [i, uri] of uris.entries()) {
      await db.owner`SELECT ub.register_client(${`redirects-${i}`}, 'Redirects', ${[uri]}, ${[uri]}, ${audience})`;
    }
    const user = await signup();
    /** The registered addresses the login server sends a code to. */
    const accepted = async (at: string) => {
      const list: string[] = [];
      for (const [i, uri] of uris.entries()) {
        const url = authorizeUrl('v'.repeat(43), { client_id: `redirects-${i}`, redirect_uri: uri, resource: audience });
        const response = await browse(url.replace(base, at), user.token);
        assert.equal(response.status, 302, uri);
        const location = new URL(response.headers.get('location')!);
        if (location.searchParams.has('code')) {
          assert.equal(`${location.origin}/`, uri);
          list.push(uri);
        } else {
          // Refused on the login server's own page: nothing goes to the address.
          assert.equal(location.origin, LOGIN_APP);
          assert.equal(location.searchParams.get('error'), 'invalid_request');
        }
      }
      return list;
    };
    assert.deepEqual(await accepted(base), ['http://localhost:10108/', 'http://127.0.0.1:10108/', 'https://shop.example.com/']);

    // Debugging another environment in dev mode doesn't loosen OAuth there. A project's own has its seeds folder.
    const folder = db.copyDb();
    mkdirSync(join(folder, 'seeds', 'qa-eu'));
    for (const environment of ['staging', 'production', 'qa-eu']) {
      const other = await start({
        env: { ...db.env(), UB_ENV: environment, UB_DEV_MODE: 'true', 'db.location': folder, 'auth.login-server': 'true' },
      });
      try {
        assert.deepEqual(await accepted(`http://localhost:${other.port}`), ['https://shop.example.com/'], environment);
      } finally {
        await other.close();
      }
    }
  });

  test("logging out: the login server's session ends; an app's refresh token goes on, without the session's id", async () => {
    const user = await signup();
    const tokens = await loginThroughApp(user.token);
    const query = new URLSearchParams({
      id_token_hint: tokens.id_token,
      post_logout_redirect_uri: REDIRECT,
      client_id: CLIENT,
    });
    const out = await browse(`${base}/api/auth/oauth2/end-session?${query}`, user.token);
    assert.equal(out.status, 302);
    assert.equal(out.headers.get('location'), REDIRECT);

    assert.equal(await (await frontend('GET', '/api/auth/get-session', user.token)).json(), null);
    const refreshed = await token({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: CLIENT,
    });
    // Better Auth's way (docs/contributing/limits.md): the id gone tells the app (the client logs its user out).
    assert.equal(refreshed.status, 200);
    assert.equal(typeof claims(tokens.access_token).sid, 'string');
    assert.equal(claims((await refreshed.json()).access_token).sid, undefined);
  });

  test('logging out without the ID token: asked first, then back to the app', async () => {
    const user = await signup();
    const query = new URLSearchParams({ client_id: CLIENT, post_logout_redirect_uri: REDIRECT });
    const page = await browse(`${base}/api/auth/oauth2/end-session?${query}`, user.token);
    assert.equal(page.status, 200);
    const confirmed = await fetch(/action="([^"]*)"/.exec(await page.text())![1]!, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        Cookie: [`unobase_session=${user.token}`, ...page.headers.getSetCookie().map((cookie) => cookie.split(';')[0])].join('; '),
        Origin: base,
        Accept: 'text/html',
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Site': 'same-origin',
      },
      body: new URLSearchParams({ action: 'confirm' }),
    });
    assert.deepEqual([confirmed.status, confirmed.headers.get('location')], [302, REDIRECT]);
    assert.equal(await (await frontend('GET', '/api/auth/get-session', user.token)).json(), null);
  });

  test("another auth.secret: the backend doesn't start, its signing key can't be read", async () => {
    await assert.rejects(
      start({ env: { ...db.env(), 'auth.login-server': 'true', 'auth.secret': 'another-secret-of-32-characters-or-more' } }),
      /can't read the login server's signing key.*auth\.secret/,
    );
  });

  test('the apps are the company\'s: a user can neither register one, nor read, change or delete them, nor sign a token', async () => {
    const { token: session } = await signup();
    const refused: [string, string, unknown?][] = [
      ['POST', '/api/auth/oauth2/create-client', { redirect_uris: ['https://evil.example/'], client_name: 'Evil' }],
      ['GET', '/api/auth/oauth2/get-clients'],
      ['GET', `/api/auth/oauth2/get-client?client_id=${CLIENT}`],
      ['POST', '/api/auth/oauth2/update-client', { client_id: CLIENT, update: { redirect_uris: ['https://evil.example/'] } }],
      ['POST', '/api/auth/oauth2/client/rotate-secret', { client_id: CLIENT }],
      ['POST', '/api/auth/oauth2/delete-client', { client_id: CLIENT }],
      ['POST', '/api/auth/oauth2/register', { redirect_uris: ['https://evil.example/'], client_name: 'Evil' }],
      ['POST', '/api/auth/admin/oauth2/create-client', { redirect_uris: ['https://evil.example/'], client_name: 'Evil' }],
      ['GET', '/api/auth/admin/oauth2/resources'],
      ['GET', '/api/auth/token'],
    ];
    for (const [method, path, body] of refused) {
      const { status } = await frontend(method, path, session, body);
      assert.ok(status >= 400 && status < 500, `${method} ${path}: ${status}`);
    }
    const [{ n }] = (await db.owner`
      SELECT count(*)::int AS n FROM ub.oauth_clients WHERE redirect_uris @> '["https://evil.example/"]'`) as unknown as [{ n: number }];
    assert.equal(n, 0);
  });

  test('ub.disable_client: no more logins or refreshes for that app', async () => {
    await db.owner`SELECT ub.register_client('kiosk', 'Kiosk', ${[REDIRECT]}, ${[]}, ${AUDIENCE})`;
    const user = await signup();
    const verifier = randomBytes(32).toString('base64url');
    const ok = await browse(authorizeUrl(verifier, { client_id: 'kiosk' }), user.token);
    assert.ok(new URL(ok.headers.get('location')!).searchParams.get('code'));

    await db.owner`SELECT ub.disable_client('kiosk')`;
    const refused = await browse(authorizeUrl(verifier, { client_id: 'kiosk' }), user.token);
    assert.equal(new URL(refused.headers.get('location') ?? `${base}/`).searchParams.get('code'), null);
    await assert.rejects(db.owner`SELECT ub.disable_client('nobody')`, /No client nobody/);
    await assert.rejects(
      db.owner`SELECT ub.register_client('bad id!', 'Bad', ${[REDIRECT]}, ${[]}, ${AUDIENCE})`,
      /client id is letters/,
    );
    await assert.rejects(
      db.owner`SELECT ub.register_client('bad', 'Bad', ${[REDIRECT]}, ${[]}, 'shop-api')`,
      /an absolute URI/,
    );
    await assert.rejects(
      db.owner`SELECT ub.register_client('bad', 'Bad', ${[REDIRECT]}, ${[]}, ${AUDIENCE}, true, 'ftp://x')`,
      /back-channel logout URI must be an http/,
    );
  });
});

test('without auth.login-server: none of it', async () => {
  const plain = await start({ env: db.env() });
  try {
    for (const path of ['/api/auth/.well-known/openid-configuration', '/api/auth/oauth2/authorize', '/api/auth/jwks']) {
      assert.equal((await fetch(`http://localhost:${plain.port}${path}`)).status, 404, path);
    }
  } finally {
    await plain.close();
  }
});
