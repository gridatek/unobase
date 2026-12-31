import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { createClient } from '../dist/index.js';

const browser = globalThis as { Notification?: unknown };
afterEach(() => delete browser.Notification);

/** A browser, with its answer to "allow the notifications?", and the subscription it has already. */
function fakeBrowser(permission: string, existingKey?: string) {
  const did: string[] = [];
  const subscription = (key: string) => ({
    endpoint: `https://fcm.googleapis.com/${key}`,
    options: { applicationServerKey: new Uint8Array(Buffer.from(key, 'base64url')).buffer },
    toJSON: () => ({ endpoint: `https://fcm.googleapis.com/${key}`, keys: { p256dh: 'p', auth: 'a' } }),
    unsubscribe: async () => (did.push(`unsubscribed ${key}`), (current = null), true),
  });
  let current = existingKey ? subscription(existingKey) : null;
  browser.Notification = { requestPermission: async () => permission };
  const registration = {
    pushManager: {
      getSubscription: async () => current,
      subscribe: async (options: { userVisibleOnly: boolean; applicationServerKey: string }) => {
        did.push(`subscribed ${options.applicationServerKey}`);
        return (current = subscription(options.applicationServerKey));
      },
    },
  } as unknown as ServiceWorkerRegistration;
  const client = createClient({
    fetch: async (url, init) => {
      did.push([init!.method, url, init!.body].filter(Boolean).join(' '));
      return init!.method === 'GET' ? Response.json({ publicKey: 'bmV3' }) : new Response(null, { status: 204 });
    },
  });
  return { client, registration, did };
}

const SENT = 'POST /api/push/subscription {"endpoint":"https://fcm.googleapis.com/bmV3","keys":{"p256dh":"p","auth":"a"}}';

test('subscribe: with the key of the backend; again when it is another one, not when it is the same', async () => {
  for (const [existing, expected] of [
    [undefined, ['GET /api/push/key', 'subscribed bmV3', SENT]],
    ['bmV3', ['GET /api/push/key', SENT]],
    ['b2xk', ['GET /api/push/key', 'unsubscribed b2xk', 'subscribed bmV3', SENT]],
  ] as const) {
    const { client, registration, did } = fakeBrowser('granted', existing);
    assert.equal(await client.push.subscribe(registration), true);
    assert.deepEqual(did, expected);
  }
});

test('subscribe: false, without a request, when the user says no or the browser has no notifications', async () => {
  const { client, registration, did } = fakeBrowser('denied');
  assert.equal(await client.push.subscribe(registration), false);
  delete browser.Notification;
  assert.equal(await client.push.subscribe(registration), false);
  assert.deepEqual(did, []);
});

test('unsubscribe: tells the backend, then the browser; nothing to do without a subscription', async () => {
  const { client, registration, did } = fakeBrowser('granted', 'bmV3');
  await client.push.unsubscribe(registration);
  await client.push.unsubscribe(registration);
  assert.deepEqual(did, ['DELETE /api/push/subscription {"endpoint":"https://fcm.googleapis.com/bmV3"}', 'unsubscribed bmV3']);
});
