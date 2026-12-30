import { createECDH } from 'node:crypto';

import type { Db, UnobaseConfig } from '@unobase/core';
import { DOCS } from '@unobase/core/internal';
import { type JobHandler, NoRetry } from '@unobase/jobs';
import { generateRequestDetails } from 'web-push';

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
export function sendPushHandler(db: Db, keys: Keys | null): JobHandler {
  return async (job) => {
    if (!keys) throw new NoRetry('Not sent: no push.public-key');
    const { device, notification } = job.payload as { device: string; notification: object };
    const [found] = await db.sql<{ endpoint: string; p256dh: string; auth: string }[]>`
      SELECT endpoint, p256dh, auth FROM ub.push_devices WHERE id = ${device}`;
    if (!found) return;
    const { endpoint, p256dh, auth } = found;
    const { method, headers, body } = generateRequestDetails({ endpoint, keys: { p256dh, auth } }, JSON.stringify(notification), {
      vapidDetails: { subject: keys.contact, publicKey: keys.publicKey, privateKey: keys.privateKey },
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
    const why = (await response.text()).slice(0, 200);
    if (response.ok) return;
    if (response.status === 404 || response.status === 410) {
      await db.sql`DELETE FROM ub.push_subscriptions WHERE id = ${device} AND endpoint = ${endpoint}`;
      return;
    }
    const error = `${new URL(endpoint).hostname} answered ${response.status}: ${why}`;
    if (response.status === 401 || response.status === 403) {
      throw new NoRetry(`${error} (is push.public-key the one this device was given?)`);
    }
    if (response.status < 500 && response.status !== 429) throw new NoRetry(error);
    throw new Error(error);
  };
}
