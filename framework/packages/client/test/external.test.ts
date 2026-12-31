/** External mode's login in a browser (docs/auth/external-auth.md), with a made-up backend and login server. */
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

// The compiled package, as apps have it (`build` first).
import { createClient } from '../dist/index.js';
import { browserStorage, SAVED_TOKENS } from './browser-storage.ts';

const LOGIN = 'https://login.example.com';

const accessToken = (claims: object) =>
  `e30.${Buffer.from(JSON.stringify({ sub: 'zoe', name: 'Zoé', ...claims })).toString('base64url')}.signature`;

beforeEach(() => {
  browserStorage();
  Object.assign(globalThis, { location: { origin: 'https://shop.example.com', search: '' } });
});

/** The app's tabs kept this access token, over. */
const saved = (token: string) =>
  localStorage.setItem(SAVED_TOKENS, JSON.stringify({ accessToken: token, refreshToken: 'refresh', expiresAt: 0 }));

/** The app opened in a tab, the login server answering a refresh with `refresh`. */
async function open(refresh: (refreshToken: string) => Response) {
  const answers: Record<string, () => unknown> = {
    'https://api.example.com/api/auth/config': () => ({ mode: 'external', issuer: LOGIN, clientId: 'shop', audience: 'shop' }),
    [`${LOGIN}/.well-known/openid-configuration`]: () => ({ token_endpoint: `${LOGIN}/token` }),
  };
  const client = createClient({
    backendUrl: 'https://api.example.com',
    auth: 'external',
    fetch: async (input, init) => {
      if (String(input) !== `${LOGIN}/token`) return Response.json(answers[String(input)]?.() ?? null);
      assert.equal(init?.credentials, 'omit');
      return refresh(new URLSearchParams(String(init.body)).get('refresh_token')!);
    },
  });
  const tab = { client, loggedOut: 0 };
  client.onLoggedOut(() => void tab.loggedOut++);
  await client.external.loginError(); // once the page's login is settled
  return tab;
}
const tokens = (access_token: string) => () => Response.json({ access_token, refresh_token: 'next', expires_in: 300 });

/** What a page load leaves, in a tab of an app that kept `before`. */
async function pageLoad(before: string, refresh: () => Response) {
  saved(before);
  const { client, loggedOut } = await open(refresh);
  const result = { token: client.token, kept: localStorage.getItem(SAVED_TOKENS) !== null, loggedOut };
  await client.external.logout().catch(() => undefined); // its timer
  return result;
}

test("the login server's session ended: its refresh token still answers, without the session's id: logged out", async () => {
  const result = await pageLoad(accessToken({ sid: 'one' }), tokens(accessToken({})));
  assert.deepEqual(result, { token: null, kept: false, loggedOut: 1 });
});

test('the session goes on: the new token', async () => {
  const next = accessToken({ sid: 'one', jti: 'next' });
  assert.deepEqual(await pageLoad(accessToken({ sid: 'one' }), tokens(next)), { token: next, kept: true, loggedOut: 0 });
});

test("a login server that doesn't name its sessions, or whose tokens aren't JWTs: the new token", async () => {
  const next = accessToken({ jti: 'next' });
  assert.deepEqual(await pageLoad(accessToken({}), tokens(next)), { token: next, kept: true, loggedOut: 0 });
  assert.deepEqual(await pageLoad('opaque', tokens('opaque-too')), { token: 'opaque-too', kept: true, loggedOut: 0 });
});

test('a refresh refused: logged out; not when there are too many from this address (429), or the server is down', async () => {
  const answer = (status: number) => () => Response.json({ error: 'refused' }, { status });
  assert.deepEqual(await pageLoad('old', answer(400)), { token: null, kept: false, loggedOut: 1 });
  for (const status of [429, 503]) {
    assert.deepEqual(await pageLoad('old', answer(status)), { token: 'old', kept: true, loggedOut: 0 }, String(status));
  }
});

test('the tabs of an app share one login: a refresh token sent once, a new tab logged in, out of one out of all', async () => {
  saved(accessToken({ sid: 'one' }));
  // As a login server that takes each refresh token once.
  const sent: string[] = [];
  const refresh = (refreshToken: string) => {
    if (sent.includes(refreshToken)) return Response.json({ error: 'invalid_grant' }, { status: 400 });
    sent.push(refreshToken);
    const access_token = accessToken({ sid: 'one', jti: `${sent.length}` });
    return Response.json({ access_token, refresh_token: `refresh-${sent.length}`, expires_in: 300 });
  };
  // Restored together, as when the browser starts.
  const tabs = await Promise.all([open(refresh), open(refresh), open(refresh)]);
  assert.deepEqual(sent, ['refresh']);
  tabs.push(await open(refresh));
  assert.deepEqual(sent, ['refresh', 'refresh-1']);
  const now = accessToken({ sid: 'one', jti: '2' });
  assert.deepEqual(tabs.map(({ client }) => client.token), [now, now, now, now]);

  await tabs[0]!.client.external.logout().catch(() => undefined);
  assert.deepEqual(tabs.map(({ client }) => client.token), [null, null, null, null]);
  // Told where the user didn't ask for it.
  assert.deepEqual(tabs.map(({ loggedOut }) => loggedOut), [0, 1, 1, 1]);
});

test("another app on the same address, or another client of this one: a login of its own", async () => {
  saved('old');
  const other = createClient({ backendUrl: 'https://api.example.com', auth: 'external', authClientId: 'shop-admin' });
  await other.external.loginError();
  assert.equal(other.token, null);
});

test('a restored login without a refresh token ends at expiry even on an idle page', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  localStorage.setItem(SAVED_TOKENS, JSON.stringify({ accessToken: 'short', expiresAt: Date.now() + 60_000 }));
  const tab = await open(() => assert.fail('nothing to refresh'));
  t.mock.timers.tick(59_999);
  assert.equal(tab.client.token, 'short');
  t.mock.timers.tick(1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(tab.client.token, null);
  assert.equal(tab.loggedOut, 1);
});
