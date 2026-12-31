import { createECDH, createHash } from 'node:crypto';

import type { Db, UnobaseConfig } from '@unobase/core';
import { DOCS } from '@unobase/core/internal';
import { type JobHandler, NoRetry } from '@unobase/jobs';
import { generateRequestDetails } from 'web-push';

import { deviceCheck } from './routes.ts';
import { isPushService } from './services.ts';

/** The job kind of a notification to a device (docs/features/push.md): enqueued by `ub.send_push()` in SQL. */
export const SEND_PUSH = 'send_push';

type Keys = NonNullable<UnobaseConfig['push']>;

/** How long to wait for the push service: a job waiting keeps its place. */
const TIMEOUT_MS = 30_000;

/** The keys are a pair: else each browser would accept the public one, and each notification would be refused. */
export function checkKeys({ publicKey, privateKey }: Keys): void {
  const pair = createECDH('prime256v1');
  try {
    pair.setPrivateKey(privateKey, 'base64url');
  } catch {
    // Not a key at all.
  }
  let made = '';
  try {
    made = pair.getPublicKey('base64url');
  } catch {
    // None was set.
  }
  if (made !== publicKey.replace(/=+$/, '')) {
    throw new Error(`Unobase: push.public-key and push.private-key are not a pair: npx web-push generate-vapid-keys makes one (${DOCS}/features/push.md)`);
  }
}

/** Sends a `send_push` job to its device. One that is gone is forgotten; one that logged out meanwhile gets nothing. */
export function sendPushHandler(db: Db, { push: keys, backendUrl }: Pick<UnobaseConfig, 'push' | 'backendUrl'>, services: readonly string[]): JobHandler {
  return async (job) => {
    if (!keys) throw new NoRetry('Not sent: no push.public-key');
    const { device, notification } = job.payload as { device: string; notification: object };
    const [found] = await db.sql<{ endpoint: string; p256dh: string; auth: string }[]>`
      SELECT endpoint, p256dh, auth FROM ub.push_devices WHERE id = ${device}`;
    if (!found) return;
    const { endpoint, p256dh, auth } = found;
    const { hostname } = new URL(endpoint);
    const forget = () => db.sql`DELETE FROM ub.push_subscriptions WHERE id = ${device} AND endpoint = ${endpoint}`;
    if (!isPushService(endpoint, services)) {
      await forget();
      throw new NoRetry(`Not sent: ${hostname} is not a push service of this backend (push({ services }))`);
    }
    // The same at each attempt: sent twice, the push service keeps one, and the browser shows one.
    const tag = createHash('sha256').update(`${device} ${job.id}`).digest('base64url').slice(0, 32);
    const content = JSON.stringify({ ...notification, tag, check: deviceCheck(backendUrl, device) });
    const { method, headers, body } = generateRequestDetails({ endpoint, keys: { p256dh, auth } }, content, {
      vapidDetails: { subject: keys.contact, publicKey: keys.publicKey, privateKey: keys.privateKey },
      topic: tag,
    });
    // fetch sets it from the body.
    delete (headers as Record<string, unknown>)['Content-Length'];
    const response = await fetch(endpoint, {
      method,
      headers: headers as Record<string, string>,
      body: new Uint8Array(body),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // The status says it all, even if the rest never comes: an error here would send it again.
    const gone = response.status === 404 || response.status === 410;
    if (response.ok || gone) {
      await response.body?.cancel().catch(() => {});
      if (gone) await forget();
      return;
    }
    const why = (await response.text().catch(() => '')).slice(0, 200);
    const error = `${hostname} answered ${response.status}: ${why}`;
    if (response.status === 401 || response.status === 403) {
      throw new NoRetry(`${error} (is push.public-key the one this device was given?)`);
    }
    if (response.status < 500 && response.status !== 429) throw new NoRetry(error);
    throw new Error(error);
  };
}
