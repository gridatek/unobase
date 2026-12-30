import { inTurn } from '@unobase/core/internal';
import { hashPassword, verifyPassword } from 'better-auth/crypto';

/**
 * Better Auth's passwords, a few at a time. Each keeps one of Node's threads busy for a while (scrypt), and the
 * signature of every session is checked on the same threads (4, or `UV_THREADPOOL_SIZE`): when many people log in at
 * once, everyone's calls would wait behind their passwords. One thread stays free.
 */
const THREADS = Number(process.env['UV_THREADPOOL_SIZE']) || 4;
const turn = inTurn(Math.max(1, THREADS - 1));

export const passwords = {
  hash: (password: string) => turn(() => hashPassword(password)),
  verify: (given: { hash: string; password: string }) => turn(() => verifyPassword(given)),
};
