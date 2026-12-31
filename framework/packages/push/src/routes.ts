import { ApiError, type FeatureContext } from '@unobase/core';
import { type Context, getCurrentUserOrThrow, readToken, sessionKey } from '@unobase/core/internal';

import { isPushService } from './services.ts';

/** A user's devices: the newest ones. Each notification is a job for each. */
const MAX_DEVICES = 20;

const DEVICES = '/api/push/devices/';

const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;

/** Open: a service worker asks, and it has no token. */
export const isDeviceCheck = (path: string): boolean => path.startsWith(DEVICES);

/** Where the service worker asks whether a notification is still for the user of its device. */
export const deviceCheck = (backendUrl: string, device: string): string => `${backendUrl}${DEVICES}${device}`;

/**
 * - `GET /api/push/key`: the application's key, for the browser's `pushManager.subscribe()`
 * - `POST /api/push/subscription`: this device gets the user's notifications, as long as its session lasts
 * - `DELETE /api/push/subscription`: not anymore
 * - `GET /api/push/devices/:id`: is a notification that this device got still for its user (open; the id is in the notification)
 */
export function pushRoutes(backend: FeatureContext, services: readonly string[]): void {
  const { app, db, config } = backend;
  const { push } = config;
  const checkOn = (): NonNullable<typeof push> => {
    if (!push) throw new ApiError(404, 'push_off', 'This backend has no push notifications (push.public-key)');
    return push;
  };

  app.get('/api/push/key', (c) => c.json({ publicKey: checkOn().publicKey }));

  app.post('/api/push/subscription', async (c) => {
    const user = getCurrentUserOrThrow(c).id;
    const sent = await c.req.json();
    const { publicKey } = checkOn();
    const { endpoint, p256dh, auth } = subscription(sent, services);
    const session = await sessionOf(backend, c, user);
    await db.asSystem(async (sql) => {
      // One device of a user at a time: else each counts without the others.
      await sql`SELECT id FROM ub.users WHERE id = ${user} FOR NO KEY UPDATE`;
      // The same browser with another user: theirs from now on, as another device. What was about to be sent isn't for them.
      await sql`
        INSERT INTO ub.push_subscriptions (user_id, session_id, external_sid, endpoint, p256dh, auth, public_key, created_at)
        VALUES (${user}, ${session.id}, ${session.sid}, ${endpoint}, ${p256dh}, ${auth}, ${publicKey}, clock_timestamp())
        ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, session_id = excluded.session_id,
          id = CASE WHEN push_subscriptions.user_id = excluded.user_id THEN push_subscriptions.id ELSE excluded.id END,
          external_sid = excluded.external_sid, p256dh = excluded.p256dh, auth = excluded.auth,
          public_key = excluded.public_key, created_at = excluded.created_at`;
      await sql`
        DELETE FROM ub.push_subscriptions WHERE id IN (
          SELECT id FROM ub.push_subscriptions WHERE user_id = ${user} ORDER BY created_at DESC, id OFFSET ${MAX_DEVICES})`;
    });
    return c.body(null, 204);
  });

  app.delete('/api/push/subscription', async (c) => {
    const user = getCurrentUserOrThrow(c).id;
    const { endpoint } = (await c.req.json<{ endpoint?: unknown } | null>()) ?? {};
    if (typeof endpoint !== 'string') throw ApiError.badRequest('invalid_input', 'Send the endpoint of the subscription');
    await db.sql`DELETE FROM ub.push_subscriptions WHERE endpoint = ${endpoint} AND user_id = ${user}`;
    return c.body(null, 204);
  });

  app.get(`${DEVICES}:id`, async (c) => {
    const id = c.req.param('id');
    const [device] = UUID.test(id) ? await db.sql`SELECT 1 FROM ub.push_devices WHERE id = ${id}` : [];
    if (!device) throw ApiError.notFound('Not a device of this user anymore');
    return c.body(null, 204, { 'Cache-Control': 'no-store' });
  });

  if (services.length > 0) backend.log(`push services accepted too: [${services.join(', ')}]`);
}

/** The session the device belongs to: its end is the end of the notifications there. */
async function sessionOf({ db, config }: FeatureContext, c: Context, user: string): Promise<{ id: string | null; sid: string | null }> {
  const token = readToken(c, config);
  if (config.auth.external && token) {
    // Checked already, with the request's user.
    const { sid } = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as { sid?: unknown };
    return { id: null, sid: typeof sid === 'string' ? sid : null };
  }
  const [session] = token
    ? await db.sql<{ id: string }[]>`
        SELECT id FROM ub.sessions WHERE user_id = ${user} AND encode(sha256(convert_to(token, 'UTF8')), 'hex') = ${sessionKey(token)}`
    : [];
  // An API key, for example: nothing would say when to stop.
  if (!session) throw new ApiError(403, 'session_required', 'Log in on this device to get notifications on it');
  return { id: session.id, sid: null };
}

/** The browser's `PushSubscription`, as JSON. Its address is one the backend will call: only a push service's. */
function subscription(sent: unknown, services: readonly string[]): { endpoint: string; p256dh: string; auth: string } {
  const { endpoint, keys } = (sent ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } | null };
  const { p256dh, auth } = keys ?? {};
  if (typeof endpoint !== 'string' || endpoint.length > 2048 || !isPushService(endpoint, services)) {
    throw ApiError.badRequest('invalid_input', "The endpoint must be a browser's push service");
  }
  if (!isKey(p256dh, 65) || !isKey(auth, 16)) {
    throw ApiError.badRequest('invalid_input', "The keys must be those of the browser's subscription: p256dh and auth");
  }
  return { endpoint, p256dh, auth };
}

const isKey = (value: unknown, bytes: number): value is string =>
  typeof value === 'string' && /^[\w-]+={0,2}$/.test(value) && Buffer.from(value, 'base64url').length === bytes;
