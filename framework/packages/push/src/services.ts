import type { Db } from '@unobase/core';

/** Chrome's (and most others'), Firefox's, Safari's, Edge's. A name that starts with a dot: any host under it. */
const SERVICES = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', '.push.apple.com', '.notify.windows.com'];

/** The backend calls this address: only a browser's push service, or one of the project's own list. */
export function isPushService(endpoint: string, others: readonly string[]): boolean {
  if (!URL.canParse(endpoint)) return false;
  const { protocol, hostname, port, username, password } = new URL(endpoint);
  if (username || password) return false;
  // The project's own list, this machine's too, whichever port.
  if (others.includes(hostname)) return protocol === 'https:' || hostname === 'localhost';
  return protocol === 'https:' && port === '' && SERVICES.some((host) => (host.startsWith('.') ? hostname.endsWith(host) : hostname === host));
}

/** The devices of a push service taken off the project's list: they get nothing more, and `ub.send_push()` doesn't count them. */
export async function forgetOtherServices(db: Db, others: readonly string[]): Promise<void> {
  const services = await db.sql<{ address: string }[]>`
    SELECT DISTINCT coalesce(substring(endpoint FROM '^[^/]*//[^/]*'), '') AS address FROM ub.push_subscriptions`;
  const refused = services.map(({ address }) => address).filter((address) => !isPushService(address, others));
  if (refused.length === 0) return;
  await db.sql`
    DELETE FROM ub.push_subscriptions WHERE coalesce(substring(endpoint FROM '^[^/]*//[^/]*'), '') = ANY(${refused})`;
}
