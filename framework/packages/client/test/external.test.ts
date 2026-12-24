/** External mode's session in a browser tab (docs/auth/external-auth.md), with a made-up backend and login server. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

// The compiled package, as apps have it (`build` first).
import { createClient } from '../dist/index.js';

const TOKENS = 'unobase.external.tokens';
const LOGIN = 'https://login.example.com';

const accessToken = (claims: object) =>
  `e30.${Buffer.from(JSON.stringify({ name: 'Zoé', ...claims })).toString('base64url')}.signature`;

/** A page load in a tab that kept `before`, the login server answering the refresh with `after`. */
async function pageLoad(before: string, after: string) {
  Object.assign(globalThis, { location: { origin: 'https://shop.example.com', search: '' } });
  sessionStorage.setItem(
    TOKENS,
    JSON.stringify({ accessToken: before, refreshToken: 'refresh', idToken: null, expiresAt: 0 }),
  );
  const answers: Record<string, unknown> = {
    'https://api.example.com/api/auth/config': { mode: 'external', issuer: LOGIN, clientId: 'shop', audience: 'shop' },
    [`${LOGIN}/.well-known/openid-configuration`]: { token_endpoint: `${LOGIN}/token` },
    [`${LOGIN}/token`]: { access_token: after, refresh_token: 'next', expires_in: 300 },
  };
  const client = createClient({
    backendUrl: 'https://api.example.com',
    auth: 'external',
    fetch: async (input) => Response.json(answers[String(input)] ?? null),
  });
  let loggedOut = 0;
  client.onLoggedOut(() => void loggedOut++);
  await client.external!.loginError(); // once the page's login is settled
  const result = { token: client.token, kept: sessionStorage.getItem(TOKENS) !== null, loggedOut };
  await client.external!.logout().catch(() => undefined); // its timer
  return result;
}

test("the login server's session ended: its refresh token still answers, without the session's id: logged out", async () => {
  const result = await pageLoad(accessToken({ sid: 'one' }), accessToken({}));
  assert.deepEqual(result, { token: null, kept: false, loggedOut: 1 });
});

test('the session goes on: the new token', async () => {
  const next = accessToken({ sid: 'one', jti: 'next' });
  assert.deepEqual(await pageLoad(accessToken({ sid: 'one' }), next), { token: next, kept: true, loggedOut: 0 });
});

test("a login server that doesn't name its sessions, or whose tokens aren't JWTs: the new token", async () => {
  const next = accessToken({ jti: 'next' });
  assert.deepEqual(await pageLoad(accessToken({}), next), { token: next, kept: true, loggedOut: 0 });
  assert.deepEqual(await pageLoad('opaque', 'opaque-too'), { token: 'opaque-too', kept: true, loggedOut: 0 });
});
