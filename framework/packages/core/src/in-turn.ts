/**
 * Runs at most `most` works at the same time: the others wait for their turn, the first come first. One that waits stops
 * when its `leave` says so, with its reason, and is forgotten: once its turn has come, it goes to its end.
 */
export function inTurn(most: number): <T>(work: () => Promise<T>, leave?: AbortSignal) => Promise<T> {
  let running = 0;
  const waiting: (() => void)[] = [];
  const wait = (leave?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const go = () => {
        leave?.removeEventListener('abort', stop);
        resolve();
      };
      const stop = () => {
        waiting.splice(waiting.indexOf(go), 1);
        reject(leave!.reason as Error);
      };
      leave?.throwIfAborted();
      leave?.addEventListener('abort', stop, { once: true });
      waiting.push(go);
    });
  return async (work, leave) => {
    if (running < most) running++;
    // The one that ends gives its place.
    else await wait(leave);
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}
