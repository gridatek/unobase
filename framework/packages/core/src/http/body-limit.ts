import { BodyTooLargeError } from './context.ts';
import type { Handler } from './router.ts';

/**
 * A route's own limit instead of `backend.max-body-size-kb`: refuses a request body larger than `maxBytes` with the
 * error `tooLarge` gives. The body is then read: the route reads it again from memory.
 */
export function bodyLimit(maxBytes: number, tooLarge: () => Error): Handler {
  return async (c, next) => {
    try {
      await c.req.bytes(maxBytes);
    } catch (e) {
      throw e instanceof BodyTooLargeError ? tooLarge() : e;
    }
    await next();
  };
}
