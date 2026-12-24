/** Better Auth's own client on this client's session (`client.authOptions`, docs/get-started/client.md), with a made-up backend. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createAuthClient } from 'better-auth/client';

// The compiled package, as apps have it (`build` first).
import { type ClientOptions, createClient } from '../dist/index.js';

interface Call {
  path: string;
  authorization: string | null;
  credentials: RequestCredentials | undefined;
}

/** A backend that answers as Better Auth does: the session's token in a header, when it sets the cookie. */
function setup(options: ClientOptions = {}) {
  const calls: Call[] = [];
  const answers: Record<string, () => Response> = {
    '/api/auth/sign-in/email': () =>
      Response.json({ token: 'raw', user: { id: '1' } }, { headers: { 'set-auth-token': 'raw.signature' } }),
    '/api/auth/get-session': () => Response.json({ user: { id: '1', roles: ['admin'] }, session: {} }),
    '/api/auth/sign-out': () => Response.json({ success: true }),
    '/api/auth/change-password': () => Response.json({ code: 'INVALID_PASSWORD' }, { status: 400 }),
  };
  const client = createClient({
    backendUrl: 'https://api.example.com',
    ...options,
    fetch: async (input, init) => {
      const path = new URL(String(input)).pathname;
      calls.push({
        path,
        authorization: new Headers(init?.headers).get('authorization'),
        credentials: init?.credentials,
      });
      return answers[path]?.() ?? Response.json(null);
    },
  });
  const sessions: boolean[] = [];
  client.realtime.sessionChanged = (loggedIn) => void sessions.push(loggedIn);
  return { client, authClient: createAuthClient(client.authOptions), calls, sessions };
}

test('token mode: a login gives this client its session, sent by both; a logout takes it back', async () => {
  const { client, authClient, calls, sessions } = setup();
  await authClient.signIn.email({ email: 'ada@example.com', password: 'secret' });
  assert.equal(client.token, 'raw.signature');
  assert.deepEqual(sessions, [true]);

  await client.rpc('hello');
  await authClient.changePassword({ currentPassword: 'wrong', newPassword: 'another' });
  assert.deepEqual(
    calls.map((call) => [call.path, call.authorization, call.credentials]),
    [
      ['/api/auth/sign-in/email', null, 'omit'],
      ['/api/rpc/hello', 'Bearer raw.signature', 'omit'],
      ['/api/auth/change-password', 'Bearer raw.signature', 'omit'],
    ],
  );
  assert.equal(client.token, 'raw.signature');

  await authClient.signOut();
  assert.equal(client.token, null);
  assert.deepEqual(sessions, [true, false]);
});

test('cookie mode: the cookie only, no token kept; the realtime connections still follow', async () => {
  const { client, authClient, calls, sessions } = setup({ auth: 'cookie' });
  await authClient.signIn.email({ email: 'ada@example.com', password: 'secret' });
  assert.equal(client.token, null);
  await authClient.signOut();
  assert.deepEqual(sessions, [true, false]);
  assert.deepEqual(calls.map((call) => [call.authorization, call.credentials]), [
    [null, 'include'],
    [null, 'include'],
  ]);
});

test('the same session given again is no change: the realtime connections stay', async () => {
  const { authClient, sessions } = setup({ auth: 'cookie' });
  await authClient.signIn.email({ email: 'ada@example.com', password: 'secret' });
  await authClient.signIn.email({ email: 'ada@example.com', password: 'secret' });
  assert.deepEqual(sessions, [true]);
});

test("external mode: the login server's user, its login; in the other modes, Better Auth's client logs in", async () => {
  const { client, calls } = setup({ auth: 'external', token: 'access-token' });
  assert.deepEqual(await client.external!.user(), { id: '1', roles: ['admin'] });
  assert.equal(calls[0]!.authorization, 'Bearer access-token');
  assert.equal(await client.external!.loginError(), null);
  await assert.rejects(client.external!.login(), /logs in from a browser/);
  assert.equal(setup().client.external, null);
});

test('authConfig(): the ways to log in', async () => {
  const config = { mode: 'default', password: true, providers: [] };
  const client = createClient({ fetch: async (input) => Response.json(input === '/api/auth/config' ? config : null) });
  assert.deepEqual(await client.authConfig(), config);
});
