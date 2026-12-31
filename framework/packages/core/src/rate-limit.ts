import { isIP } from 'node:net';

import type { Sql } from './db.ts';
import { ApiError } from './errors.ts';
import type { RequestState } from './http/context.ts';

const SECONDS = { second: 1, minute: 60, hour: 3600, day: 86_400 };

export type RateLimitPeriod = keyof typeof SECONDS;

/** How many calls a user or a visitor may make: 5 per minute. */
export interface RateLimit {
  max: number;
  per: RateLimitPeriod;
}

/** Whether `max` and `per` are a limit: from a SQL comment, or from JavaScript, whose types nothing checks. */
export function isRateLimit(max: number, per: string): boolean {
  return Number.isInteger(max) && max >= 1 && max <= 1_000_000 && Object.hasOwn(SECONDS, per);
}

/** When each pool's counts that are over were last deleted. */
const cleaned = new WeakMap<Sql, number>();
const CLEAN_EVERY_MS = 60_000;

/**
 * Counts a call of `name` by who is calling, or stops it with a 429: more than `max` since the first one, `per` ago at
 * most. Counted before the call, on its own: a call that fails counts, and many at once can't pass the limit. Each period has
 * its own count: nobody waits for the end of one that was changed, and a name may have two limits (5 a minute, 100 a day).
 */
export async function countCall(sql: Sql, { user, address }: RequestState, name: string, { max, per }: RateLimit): Promise<void> {
  if (!address) throw new Error('Unobase: ub.rateLimitOrThrow() outside a request: there is no call to count');
  const key = `${name}/${per} ${user ? user.id : network(address())}`;
  if (performance.now() - (cleaned.get(sql) ?? -Infinity) > CLEAN_EVERY_MS) {
    cleaned.set(sql, performance.now());
    await sql`
      DELETE FROM ub.call_counts WHERE key IN (SELECT key FROM ub.call_counts WHERE resets_at <= now() FOR UPDATE SKIP LOCKED)`;
  }
  // One statement, past the limit too: a SELECT beside it wouldn't see the count of a call made at the same time.
  const [answer] = await sql<{ refused: boolean; wait: number }[]>`
    INSERT INTO ub.call_counts AS calls (key, count, resets_at) VALUES (${key}, 1, now() + make_interval(secs => ${SECONDS[per]}))
    ON CONFLICT (key) DO UPDATE
    SET count = CASE WHEN calls.resets_at <= now() THEN 1 WHEN calls.count < ${max} THEN calls.count + 1 ELSE calls.count END,
        resets_at = CASE WHEN calls.resets_at <= now() THEN excluded.resets_at ELSE calls.resets_at END
    RETURNING coalesce(old.resets_at > now() AND old.count >= ${max}, false) AS refused,
              CAST(ceil(extract(epoch FROM new.resets_at - now())) AS integer) AS wait`;
  // A call that waited for another one started before it: a little more than the period.
  if (answer!.refused) throw ApiError.tooManyRequests(Math.min(Math.max(1, answer!.wait), SECONDS[per]));
}

/**
 * An address, or an IPv6 one's network (/64): a connection has all of its addresses, which would be a count each. An IPv4
 * address written as an IPv6 one (`::ffff:203.0.113.9`, `::ffff:cb00:7109`) is the IPv4 one.
 */
function network(address: string): string {
  if (isIP(address) !== 6) return address;
  const [start, end] = new URL(`http://[${address.split('%')[0]}]`).hostname
    .slice(1, -1)
    .split('::')
    .map((part) => part.split(':').filter(Boolean)) as [string[], string[]?];
  const parts = [...start, ...Array<string>(8 - start.length - (end?.length ?? 0)).fill('0'), ...(end ?? [])];
  if (parts.slice(0, 6).join(':') !== '0:0:0:0:0:ffff') return parts.slice(0, 4).join(':');
  return parts
    .slice(6)
    .flatMap((part) => [parseInt(part, 16) >> 8, parseInt(part, 16) & 255])
    .join('.');
}
