/**
 * Push notifications (docs/features/push.md), from `ub.send_push()` in SQL to a user's devices: a push service and devices of
 * the tests' own (push-service.ts), a real server and PostgreSQL migrated by Flyway. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';

import { generateVAPIDKeys } from 'web-push';

import { auth } from '@unobase/auth';
import { jobs } from '@unobase/jobs';
import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

import { FakeOidcProvider } from '../../auth/test/fake-oidc.ts';
import { push } from '../src/index.ts';
import { type FakeDevice, PushService } from './push-service.ts';

const keys = generateVAPIDKeys();
const service = new PushService();
const provider = new FakeOidcProvider();
let db: Database;
let server: RunningServer;
let external: RunningServer;

before(async () => {
  [db] = await Promise.all([startDatabase(), service.start(), provider.start()]);
  const env = {
    ...db.env(),
    'push.public-key': keys.publicKey,
    'push.private-key': keys.privateKey,
    'push.contact': 'mailto:admin@example.com',
  };
  const features = () => [auth(), jobs(), push({ services: ['localhost'] })];
  server = await start({ env, features: features() });
  external = await start({
    env: {
      ...env,
      'jobs.concurrency': '0',
      'auth.mode': 'external',
      'auth.external.issuer': provider.issuer,
      'auth.external.audience': 'demo-api',
      'auth.external.client-id': 'demo-web',
      'auth.external.scope': 'openid email profile',
    },
    features: features(),
  });
});

after(async () => {
  await server?.close();
  await external?.close();
  await db?.stop();
  await provider.stop();
  service.stop();
});

beforeEach(async () => {
  await db.owner`DELETE FROM ub.jobs`;
});

interface User {
  id: string;
  email: string;
  token: string;
}

async function post(path: string, body: object): Promise<Response> {
  return fetch(`http://localhost:${server.port}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function signUp(): Promise<User> {
  const email = `${randomUUID()}@example.com`;
  const response = await post('/api/auth/sign-up/email', { email, password: 'correct-horse-battery', name: 'Ada' });
  return { id: ((await response.json()) as { user: { id: string } }).user.id, email, token: response.headers.get('set-auth-token')! };
}

/** The same user, on another device: another session. */
async function signIn({ id, email }: User): Promise<User> {
  const response = await post('/api/auth/sign-in/email', { email, password: 'correct-horse-battery' });
  return { id, email, token: response.headers.get('set-auth-token')! };
}

function call(method: string, path: string, token: string | null, body?: unknown, target = server): Promise<Response> {
  return fetch(`http://localhost:${target.port}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
}

/** The user's browser asks for the notifications. */
async function subscribe({ token }: Pick<User, 'token'>, device: FakeDevice = service.device(), target = server): Promise<FakeDevice> {
  const response = await call('POST', '/api/push/subscription', token, device.subscription, target);
  assert.equal(response.status, 204, await response.text());
  return device;
}

/** As a function of the project does, called by someone: how many devices it goes to. */
const send = async (to: string, title = 'Hello', body: string | null = null, url: string | null = null, from = to): Promise<number> =>
  server.db.asUser(from, async (sql) => (await sql`SELECT ub.send_push(${to}, ${title}, ${body}, ${url}) AS devices`)[0]!.devices);

async function settled(): Promise<{ status: string; last_error: string | null; attempts: number }[]> {
  for (let i = 0; i < 100; i++) {
    const rows = await db.owner<{ status: string; last_error: string | null; attempts: number }[]>`
      SELECT status, last_error, attempts FROM ub.jobs WHERE kind = 'send_push' ORDER BY id`;
    if (rows.every(({ status }) => status === 'done' || status === 'failed')) return rows.map((row) => ({ ...row }));
    await db.owner`UPDATE ub.jobs SET run_at = now() WHERE status = 'pending' AND run_at > now()`;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('The jobs did not end');
}

test("to each of a user's devices, encrypted for it, and to nobody else's", async () => {
  const [ada, bob] = [await signUp(), await signUp()];
  const [phone, laptop, bobs] = [await subscribe(ada), await subscribe(await signIn(ada)), await subscribe(bob)];
  // Whoever is calling: it is Bob who writes to Ada.
  assert.equal(await send(ada.id, 'Bob — réponse', 'On my way 🚲', '/chats/42', bob.id), 2);
  await settled();
  for (const device of [phone, laptop]) {
    assert.deepEqual(device.notifications, [{ title: 'Bob — réponse', body: 'On my way 🚲', url: '/chats/42' }]);
    const { headers, body } = device.requests[0]!;
    assert.doesNotMatch(body.toString('latin1'), /On my way/);
    const [, token, key] = /^vapid t=([^,]+), k=(.+)$/.exec(headers.authorization!)!;
    assert.equal(key, keys.publicKey);
    const { aud, sub } = JSON.parse(Buffer.from(token!.split('.')[1]!, 'base64url').toString()) as { aud: string; sub: string };
    assert.deepEqual([aud, sub], [new URL(device.endpoint).origin, 'mailto:admin@example.com']);
  }
  assert.deepEqual(bobs.requests, []);
  // A title alone, from Node.
  assert.equal(await server.db.asSystem(() => (server as any).sendPush(bob.id, 'Only a title')), 1);
  await settled();
  assert.deepEqual(bobs.notifications, [{ title: 'Only a title' }]);
});

test('with the change, or not at all; 0 for a user without a device; a mistake is said', async () => {
  const ada = await signUp();
  assert.equal(await send(ada.id), 0);
  const device = await subscribe(ada);
  await assert.rejects(server.db.asUser(ada.id, async (sql) => {
    await sql`SELECT ub.send_push(${ada.id}, 'Hello')`;
    throw new Error('undone');
  }), /undone/);
  assert.deepEqual(await settled(), []);
  await assert.rejects(send(randomUUID(), 'Hello', null, null, ada.id), /No such user/);
  await assert.rejects(send(ada.id, ' '), /needs a title/);
  await assert.rejects(send(ada.id, 'Hello', 'é'.repeat(1500)), /too long/);
  assert.equal(await send(ada.id, 'Hello', 'e'.repeat(2900)), 1);
  await settled();
  assert.equal(device.requests.length, 1);
});

test('a device belongs to its session: logged out, revoked, banned or expired, it gets nothing more', async () => {
  const ada = await signUp();
  const [first, second, third, fourth] = [ada, await signIn(ada), await signIn(ada), await signIn(ada)];
  const devices = [await subscribe(first), await subscribe(second), await subscribe(third), await subscribe(fourth)];
  assert.equal(await send(ada.id), 4);
  await settled();

  assert.equal((await call('POST', '/api/auth/sign-out', first.token, {})).status, 200);
  assert.equal(await send(ada.id), 3);
  await settled();
  await db.owner`UPDATE ub.sessions SET expires_at = now() - interval '1 minute' WHERE token = ${second.token.split('.')[0]!}`;
  assert.equal(await send(ada.id), 2);
  await settled();
  // Logged out between the change and its sending: no.
  await server.db.asUser(ada.id, async (sql) => {
    await sql`SELECT ub.send_push(${ada.id}, 'Late')`;
    await db.owner`DELETE FROM ub.sessions WHERE token = ${third.token.split('.')[0]!}`;
  });
  assert.ok((await settled()).every(({ status }) => status === 'done'));
  assert.deepEqual(devices.map((device) => device.requests.length), [1, 2, 3, 4]);

  // The browser is someone else's now: theirs, not Ada's, whose notification was about to be sent.
  const bob = await signUp();
  await server.db.asUser(ada.id, async (sql) => {
    await sql`SELECT ub.send_push(${ada.id}, 'For Ada only')`;
    await subscribe(bob, devices[3]);
  });
  await settled();
  assert.equal(devices[3]!.requests.length, 4);
  assert.deepEqual([await send(ada.id), await send(bob.id)], [0, 1]);

  // No more on this one, though still logged in. Only by who it belongs to.
  const { endpoint } = devices[3]!;
  assert.equal((await call('DELETE', '/api/push/subscription', (await signIn(ada)).token, { endpoint })).status, 204);
  assert.equal(await send(bob.id), 1);
  assert.equal((await call('DELETE', '/api/push/subscription', bob.token, { endpoint })).status, 204);
  assert.equal(await send(bob.id), 0);
});

test('in external mode, the session is the login server’s: its logout stops the device', async () => {
  const token = (sub: string, sid?: string) =>
    provider.accessToken({ sub, aud: 'demo-api', email: `${sub}@example.com`, email_verified: true, name: 'Eve', ...(sid && { sid }) });
  const logout = async (claims: object) => {
    const response = await fetch(`http://localhost:${external.port}/api/auth/backchannel-logout`, {
      method: 'POST',
      body: new URLSearchParams({
        logout_token: provider.accessToken({ ...claims, aud: 'demo-web', events: { 'http://schemas.openid.net/event/backchannel-logout': {} } }),
      }),
    });
    assert.equal(response.status, 200, await response.text());
  };
  const [eve, zoe] = [randomUUID(), randomUUID()];
  for (const sid of ['one', 'two']) await subscribe({ token: token(eve, sid) }, service.device(), external);
  await subscribe({ token: token(zoe) }, service.device(), external);
  const devices = async (sub: string) =>
    (await db.owner`SELECT s.id FROM ub.push_subscriptions s JOIN ub.accounts a ON a.user_id = s.user_id WHERE a.account_id = ${sub}`).length;
  assert.deepEqual([await devices(eve), await devices(zoe)], [2, 1]);
  await logout({ sid: 'one' });
  assert.deepEqual([await devices(eve), await devices(zoe)], [1, 1]);
  await logout({ sub: zoe });
  assert.deepEqual([await devices(eve), await devices(zoe)], [1, 0]);
});

test('a device that is gone is forgotten; a service that fails is asked again, for that device only', async () => {
  const ada = await signUp();
  const [gone, unknown, busy, fine] = [await subscribe(ada), await subscribe(ada), await subscribe(ada), await subscribe(ada)];
  gone.answers.push(410);
  unknown.answers.push(404);
  busy.answers.push(503, 429);
  assert.equal(await send(ada.id), 4);
  assert.deepEqual((await settled()).map(({ status, attempts }) => [status, attempts]), [['done', 1], ['done', 1], ['done', 3], ['done', 1]]);
  assert.deepEqual([busy.requests.length, fine.requests.length], [3, 1]);
  assert.equal(await send(ada.id), 2);
  await settled();
});

test('refused by the service: a failed job that says why, at once', async () => {
  const ada = await signUp();
  const device = await subscribe(ada);
  device.answers.push(403);
  await send(ada.id);
  const [refused] = await settled();
  assert.deepEqual([refused!.status, refused!.attempts], ['failed', 1]);
  assert.match(refused!.last_error!, /localhost.* 403: why not.*push\.public-key/);
  // It never sends the backend elsewhere.
  device.answers.push(301, 301, 301, 301, 301);
  await send(ada.id);
  assert.equal((await settled())[1]!.status, 'failed');
});

test("only a browser's push service, with its keys, for a logged-in user", async () => {
  const ada = await signUp();
  const { keys: own } = service.device().subscription;
  const answer = async (subscription: unknown, token: string | null = ada.token) => {
    const response = await call('POST', '/api/push/subscription', token, subscription);
    return [response.status, response.status === 204 ? null : ((await response.json()) as { error: string }).error];
  };
  for (const endpoint of [
    'https://fcm.googleapis.com/fcm/send/abc', 'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://web.push.apple.com/abc', 'https://wns2-par02p.notify.windows.com/w/?token=abc',
  ]) assert.deepEqual(await answer({ endpoint, keys: own }), [204, null], endpoint);
  // The backend will call this address: never one of someone's choice.
  for (const endpoint of [
    'http://169.254.169.254/latest', 'https://example.com/push', 'http://fcm.googleapis.com/abc', 'https://fcm.googleapis.com.example.com/abc',
    'https://fcm.googleapis.com:8443/abc', 'https://ada@fcm.googleapis.com/abc', 'https://notify.windows.com.example.com/', 'fcm.googleapis.com', 42, null,
    `https://fcm.googleapis.com/${'a'.repeat(3000)}`,
  ]) assert.deepEqual(await answer({ endpoint, keys: own }), [400, 'invalid_input'], String(endpoint).slice(0, 60));
  const endpoint = 'https://fcm.googleapis.com/fcm/send/abc';
  for (const wrong of [undefined, {}, { ...own, auth: 'short' }, { ...own, p256dh: '!'.repeat(87) }]) {
    assert.deepEqual(await answer({ endpoint, keys: wrong }), [400, 'invalid_input']);
  }
  assert.deepEqual(await answer({ endpoint, keys: own }, null), [401, 'unauthorized']);
  const key = await call('GET', '/api/push/key', ada.token);
  assert.deepEqual(await key.json(), { publicKey: keys.publicKey });
  assert.equal((await call('GET', '/api/push/key', null)).status, 401);
});

test('the newest 20 devices of a user: another one takes the place of the oldest', async () => {
  const ada = await signUp();
  const first = await subscribe(ada);
  for (let i = 0; i < 20; i++) await subscribe(ada);
  assert.equal(await send(ada.id), 20);
  await settled();
  assert.equal(first.requests.length, 0);
});

test('without keys, no device can ask; keys that are wrong stop the startup', async () => {
  const off = await start({ env: db.env(), features: [auth(), jobs(), push()] });
  try {
    const { token } = await signUp();
    for (const [method, path, body] of [['GET', '/api/push/key'], ['POST', '/api/push/subscription', service.device().subscription]] as const) {
      const response = await call(method, path, token, body, off);
      assert.deepEqual([response.status, ((await response.json()) as { error: string }).error], [404, 'push_off'], path);
    }
  } finally {
    await off.close();
  }
  const wrong = (env: Record<string, string>) =>
    start({ env: { ...db.env(), 'push.public-key': keys.publicKey, 'push.private-key': keys.privateKey, 'push.contact': 'mailto:a@example.com', ...env }, features: [auth(), jobs(), push()] });
  await assert.rejects(wrong({ 'push.private-key': '' }), /push\.private-key is required/);
  await assert.rejects(wrong({ 'push.private-key': generateVAPIDKeys().privateKey }), /push\.public-key and push\.private-key are not a pair/);
  await assert.rejects(wrong({ 'push.contact': 'admin@example.com' }), /push\.contact must be mailto: .* or https:/);
});
