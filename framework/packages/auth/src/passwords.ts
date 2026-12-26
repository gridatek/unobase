import { hashPassword, verifyPassword } from 'better-auth/crypto';

/**
 * Better Auth's passwords, a few at a time. Each keeps one of Node's threads busy for a while (scrypt), and the
 * signature of every session is checked on the same threads (4, or `UV_THREADPOOL_SIZE`): when many people log in at
 * once, everyone's calls would wait behind their passwords. One thread stays free.
 */
const THREADS = Number(process.env['UV_THREADPOOL_SIZE']) || 4;
const MOST = Math.max(1, THREADS - 1);

let running = 0;
const waiting: (() => void)[] = [];

async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (running < MOST) running++;
  // The one that ends gives its place.
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

export const passwords = {
  hash: (password: string) => inTurn(() => hashPassword(password)),
  verify: (given: { hash: string; password: string }) => inTurn(() => verifyPassword(given)),
};
