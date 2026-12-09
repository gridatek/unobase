import { BodyTooLargeError } from './context.ts';
import type { UnobaseHandler } from './router.ts';

/**
 * Refuses a request body larger than `maxSize` bytes, with the error `tooLarge` gives: by its `Content-Length`, or
 * while reading it. The body is then read: the route reads it again from memory.
 */
export function bodyLimit(maxSize: number, tooLarge: () => Error): UnobaseHandler {
  return async (c, next) => {
    const length = Number(c.req.header('Content-Length'));
    if (Number.isFinite(length) && length > maxSize) throw tooLarge();
    try {
      await c.req.bytes(maxSize);
    } catch (e) {
      throw e instanceof BodyTooLargeError ? tooLarge() : e;
    }
    await next();
  };
}
