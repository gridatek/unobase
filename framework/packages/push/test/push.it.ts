/**
 * Push notifications (docs/features/push.md), from `ub.send_push()` in SQL to a user's devices: a push service and devices of
 * the tests' own (push-service.ts), a real server and PostgreSQL migrated by Flyway. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import { runInNewContext } from 'node:vm';

import { generateVAPIDKeys } from 'web-push';

import { auth } from '@unobase/auth';
import { jobs } from '@unobase/jobs';
import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

import { FakeOidcProvider } from '../../auth/test/fake-oidc.ts';
import { push } from '../src/index.ts';
import { sendPushHandler } from '../src/sender.ts';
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

/** What the user sees: the guide's service worker, as written, gets what the push service kept for the device. */
async function seen(device: FakeDevice): Promise<{ title: string; body?: string; data?: { url?: string } }[]> {
  const guide = await readFile(new URL('../../../../docs/features/push.md', import.meta.url), 'utf8');
  const [, code] = /```js\r?\n(\/\/ public\/sw\.js[^]*?)```/.exec(guide)!;
  const listeners: Record<string, (event: object) => void> = {};
  // A notification takes the place of the one with its tag.
  const shown = new Map<unknown, { title: string }>();
  runInNewContext(code!, {
    self: {
      addEventListener: (name: string, listener: (event: object) => void) => (listeners[name] = listener),
      registration: {
        showNotification: async (title: string, options: { tag?: string }) => shown.set(options.tag ?? Symbol(title), { title, ...options }),
      },
    },
    // apps.<name>.url, which these servers don't have as theirs: their port is any free one.
    fetch: (address: string) => fetch(address.replace('http://localhost:10100', `http://localhost:${server.port}`)),
  });
  for (const notification of device.notifications) {
    let work: Promise<unknown> | undefined;
    listeners['push']!({ data: { json: () => notification }, waitUntil: (promise: Promise<unknown>) => (work = promise) });
    await work;
  }
  return [...shown.values()];
}

test("to each of a user's devices, encrypted for it, and to nobody else's", async () => {
  const [ada, bob] = [await signUp(), await signUp()];
  const [phone, laptop, bobs] = [await subscribe(ada), await subscribe(await signIn(ada)), await subscribe(bob)];
  // Whoever is calling: it is Bob who writes to Ada.
  assert.equal(await send(ada.id, 'Bob — réponse', 'On my way 🚲', '/chats/42', bob.id), 2);
  await settled();
  for (const device of [phone, laptop]) {
    const [{ tag, check, ...content }, ...more] = device.notifications as [Record<string, string>];
    assert.deepEqual([content, more], [{ title: 'Bob — réponse', body: 'On my way 🚲', url: '/chats/42' }, []]);
    assert.ok(tag && check, JSON.stringify({ tag, check }));
    assert.deepEqual((await seen(device)).map(({ title, body, data }) => [title, body, data?.url]), [['Bob — réponse', 'On my way 🚲', '/chats/42']]);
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
  assert.deepEqual((await seen(bobs)).map(({ title, body }) => [title, body]), [['Only a title', undefined]]);
});

test('kept by the push service until the browser is open: what it says is shown to who it is for, or to nobody', async () => {
  const [ada, bob] = [await signUp(), await signUp()];
  const secret = async (device: FakeDevice) => JSON.stringify(await seen(device)).includes('Your test results');
  const waits = async (user: User) => {
    const device = await subscribe(user);
    await send(user.id, 'Your test results', 'They are here');
    await settled();
    return device;
  };
  const again = await signIn(ada);
  const [out, others, expired, same] = [await waits(await signIn(ada)), await waits(await signIn(ada)), await waits(await signIn(ada)), await waits(again)];
  for (const device of [out, others, expired, same]) assert.equal(await secret(device), true);

  const session = async ({ endpoint }: FakeDevice) =>
    (await db.owner`SELECT session_id AS id FROM ub.push_subscriptions WHERE endpoint = ${endpoint}`)[0]!.id as string;
  await db.owner`DELETE FROM ub.sessions WHERE id = ${await session(out)}`;
  await subscribe(bob, others);
  await db.owner`UPDATE ub.sessions SET expires_at = now() - interval '1 minute' WHERE id = ${await session(expired)}`;
  await subscribe(await signIn(ada), same);
  assert.deepEqual([await secret(out), await secret(others), await secret(expired), await secret(same)], [false, false, false, true]);
  // A browser wants something to show, each time.
  assert.ok((await seen(others)).length > 0);

  const check = (id: string) => call('GET', `/api/push/devices/${id}`, null);
  const { id } = (await db.owner`SELECT id FROM ub.push_subscriptions WHERE endpoint = ${same.endpoint}`)[0]!;
  const yes = await check(id as string);
  assert.deepEqual([yes.status, yes.headers.get('cache-control')], [204, 'no-store']);
  for (const other of [randomUUID(), 'x']) assert.equal((await check(other)).status, 404);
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

test('accepted once, sent once: whatever happens to the rest of the answer', async () => {
  const ada = await signUp();
  const [cut, gone, lost] = [await subscribe(ada), await subscribe(ada), await subscribe(ada)];
  cut.answers.push({ cut: 201 });
  gone.answers.push({ cut: 410 });
  lost.answers.push('lost');
  assert.equal(await send(ada.id), 3);
  assert.ok((await settled()).every(({ status }) => status === 'done'));
  assert.deepEqual([cut.requests.length, gone.requests.length], [1, 1]);
  // No answer at all: sent again, as the same one, for the push service and for the browser.
  const topics = () => lost.requests.map(({ headers }) => headers['topic']);
  assert.equal(topics().length, 2);
  assert.ok(topics()[0]);
  assert.equal(topics()[0], topics()[1]);
  assert.equal((await seen(lost)).length, 1);
  assert.equal(await send(ada.id), 2);
  await settled();
  assert.notEqual(topics()[2], topics()[0]);
  assert.equal((await seen(lost)).length, 2);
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

test('asked for at the same time too: 20 devices', async () => {
  const ada = await signUp();
  await Promise.all(Array.from({ length: 30 }, () => subscribe(ada)));
  const [{ devices }] = (await db.owner`SELECT count(*) AS devices FROM ub.push_subscriptions WHERE user_id = ${ada.id}`) as any;
  assert.equal(devices, 20);
});

/** Another start of the backend, with these settings: what it does to the devices. */
const restart = async (env: Record<string, string>, services: string[] = ['localhost']) => {
  const other = await start({ env: { ...db.env(), 'jobs.concurrency': '0', ...env }, features: [auth(), jobs(), push({ services })] });
  await other.close();
};
const KEYS = { 'push.public-key': keys.publicKey, 'push.private-key': keys.privateKey, 'push.contact': 'mailto:admin@example.com' };

test('a push service that is no longer accepted gets nothing more, and its devices are forgotten', async () => {
  const ada = await signUp();
  const [device, other] = [await subscribe(ada), await subscribe(ada)];
  // About to be sent.
  const [{ id }] = (await db.owner`SELECT id FROM ub.push_subscriptions WHERE endpoint = ${device.endpoint}`) as any;
  const handler = sendPushHandler(server.db, server.config, []);
  await assert.rejects(async () => handler({ id: 1, payload: { device: id, notification: { title: 'Hello' } } } as never), /localhost.*push\(\{ services \}\)/);
  assert.equal(await send(ada.id), 1);
  await settled();
  assert.deepEqual([device.requests.length, other.requests.length], [0, 1]);

  await restart(KEYS, []);
  assert.equal(await send(ada.id), 0);
});

test('0 devices when no notification can be sent: without keys, or with others than the devices were given', async () => {
  const ada = await signUp();
  await subscribe(ada);
  await restart({});
  assert.equal(await send(ada.id), 0);
  const others = generateVAPIDKeys();
  await restart({ ...KEYS, 'push.public-key': others.publicKey, 'push.private-key': others.privateKey });
  assert.equal(await send(ada.id), 0);
  assert.deepEqual(await settled(), []);
  // The first keys again: the devices are still there.
  await restart(KEYS);
  assert.equal(await send(ada.id), 1);
  await settled();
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
