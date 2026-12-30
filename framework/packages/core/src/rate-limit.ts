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
 * most. Counted before the call, on its own: a call that fails counts, and many at once can't pass the limit.
 */
export async function countCall(sql: Sql, { user, address }: RequestState, name: string, { max, per }: RateLimit): Promise<void> {
  if (!address) throw new Error('Unobase: ub.rateLimitOrThrow() outside a request: there is no call to count');
  const key = `${name} ${user ? user.id : network(address())}`;
  if (performance.now() - (cleaned.get(sql) ?? -Infinity) > CLEAN_EVERY_MS) {
    cleaned.set(sql, performance.now());
    await sql`
      DELETE FROM ub.call_counts WHERE key IN (SELECT key FROM ub.call_counts WHERE resets_at <= now() FOR UPDATE SKIP LOCKED)`;
  }
  const [answer] = await sql<{ counted: boolean; wait: number | null }[]>`
    WITH counted AS (
      INSERT INTO ub.call_counts AS calls (key, count, resets_at) VALUES (${key}, 1, now() + make_interval(secs => ${SECONDS[per]}))
      ON CONFLICT (key) DO UPDATE
      SET count = CASE WHEN calls.resets_at <= now() THEN 1 ELSE calls.count + 1 END,
          resets_at = CASE WHEN calls.resets_at <= now() THEN excluded.resets_at ELSE calls.resets_at END
      WHERE calls.resets_at <= now() OR calls.count < ${max}
      RETURNING 1
    )
    SELECT EXISTS (SELECT 1 FROM counted) AS counted,
           (SELECT CAST(ceil(extract(epoch FROM resets_at - now())) AS integer) FROM ub.call_counts WHERE key = ${key}) AS wait`;
  if (!answer!.counted) throw ApiError.tooManyRequests(Math.max(1, answer!.wait ?? 1));
}

/** An address, or an IPv6 one's network (/64): a connection has all of its addresses, which would be a count each. */
function network(address: string): string {
  if (isIP(address) !== 6) return address;
  const v4 = /^::ffff:([\d.]+)$/i.exec(address)?.[1];
  if (v4) return v4;
  const [start, end] = new URL(`http://[${address.split('%')[0]}]`).hostname
    .slice(1, -1)
    .split('::')
    .map((part) => part.split(':').filter(Boolean)) as [string[], string[]?];
  return [...start, ...Array<string>(8 - start.length - (end?.length ?? 0)).fill('0'), ...(end ?? [])].slice(0, 4).join(':');
}
