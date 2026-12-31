import type { Db } from '@unobase/core';
import { inTurn } from '@unobase/core/internal';
import { hashPassword, verifyPassword } from 'better-auth/crypto';

/**
 * Better Auth's passwords, a few at a time. Each keeps one of Node's threads busy for a while (scrypt), and the
 * signature of every session is checked on the same threads (4, or `UV_THREADPOOL_SIZE`): when many people log in at
 * once, everyone's calls would wait behind their passwords. One thread stays free.
 */
const THREADS = Number(process.env['UV_THREADPOOL_SIZE']) || 4;
const turn = inTurn(Math.max(1, THREADS - 1));

/** Better Auth's hash: a salt and a key, in hex. Another one comes from the app the users had before. */
const OWN_HASH = /^[0-9a-f]{32}:[0-9a-f]{128}$/;

/** Whether a password is the one of a hash that isn't Better Auth's: bcrypt, argon2… */
export type VerifyOldPassword = (given: { hash: string; password: string }) => Promise<boolean> | boolean;

/** With `verifyOld`, the users brought over log in with their password, whose hash becomes Better Auth's (docs/auth/existing-users.md). */
export function passwords(db: Db, verifyOld?: VerifyOldPassword) {
  const hash = (password: string) => turn(() => hashPassword(password));
  return {
    hash,
    verify: async (given: { hash: string; password: string }): Promise<boolean> => {
      if (!verifyOld || OWN_HASH.test(given.hash)) return turn(() => verifyPassword(given));
      // `true` alone: a mistake in the project's function must not let anyone in.
      if ((await turn(async () => verifyOld(given))) !== true) return false;
      const own = await hash(given.password);
      // By the old hash: nothing changes when another login, or a new password, replaced it meanwhile.
      await db.sql`
        UPDATE ub.accounts SET password = ${own}, updated_at = now()
        WHERE provider_id = 'credential' AND password = ${given.hash}`;
      return true;
    },
  };
}
