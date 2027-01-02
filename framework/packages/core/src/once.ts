import { createHash } from 'node:crypto';

import type { TransactionSql } from './db.ts';
import { ApiError } from './errors.ts';
import type { RequestState } from './http/context.ts';

/** A call that can be sent again: the key its caller gave it, and a mark of what it asks. */
export interface KeyedCall {
  key: string;
  call: string;
}

/**
 * The call of a request that has an `Idempotency-Key`, else null. `args`: what it asks, as text. Refused for a visitor:
 * nothing says that two of them are the same one, so it can't be kept for them.
 */
export function keyedCall({ sent, user, twoFactorPassed }: RequestState, args: string): KeyedCall | null {
  const request = sent?.();
  if (request?.key === undefined) return null;
  const { key, to } = request;
  if (key === '' || key.length > 255) throw ApiError.badRequest('invalid_key', 'Idempotency-Key must have 1 to 255 characters');
  if (!user) throw ApiError.badRequest('key_needs_login', "Idempotency-Key needs a logged-in user: a visitor's call can't be told from another's");
  // With the second step: what a session that passed it was answered is not for one that didn't.
  return { key, call: createHash('sha256').update(JSON.stringify([to, twoFactorPassed, args])).digest('base64url') };
}

/**
 * Runs a call once for its key, in its transaction: the answer is kept with what the call changed, or not at all. Sent
 * again, it has the first one's answer, after waiting for it if it still runs. Kept a day.
 */
export async function once(sql: TransactionSql, { key, call }: KeyedCall, run: () => Promise<string | null>): Promise<string | null> {
  const [taken] = await sql<{ is_new: boolean; same: boolean | null; answer: string | null }[]>`
    SELECT is_new, same, answer FROM ub.take_call_key(${key}, ${call})`;
  if (!taken!.is_new) {
    if (!taken!.same) throw new ApiError(422, 'key_reused', 'This Idempotency-Key was already used for another call: each call needs its own');
    return taken!.answer;
  }
  const answer = await run();
  await sql`SELECT ub.keep_call_answer(${key}, ${answer})`;
  return answer;
}
