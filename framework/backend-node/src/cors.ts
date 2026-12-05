import type { MiddlewareHandler } from 'hono';

import { errorBody } from './errors.ts';

/**
 * Cross-origin requests from the frontends of `UB_CORS_ORIGINS` (docs/deployment.md, frontend on another origin), with
 * the same rules as CorsFilter.java:
 *
 * - an allowed origin gets `Access-Control-Allow-Origin` and `-Allow-Credentials` on every response, errors included;
 * - a preflight (`OPTIONS` with `Access-Control-Request-Method`) is answered here, before the login check: 204 with the
 *   allowed methods and headers for an allowed origin, 403 otherwise;
 * - everything else passes through unchanged. No origins (the default): no CORS at all.
 */

export const CORS_METHODS = 'GET, POST, PUT, PATCH, DELETE';
export const CORS_HEADERS = 'Accept, Authorization, Content-Type, Last-Event-ID';
export const CORS_MAX_AGE = '3600';

/** `scheme://host[:port]`, as a browser sends it in `Origin`: no path, no trailing slash, no default port. */
export function isOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === value;
  } catch {
    return false;
  }
}

export function cors(origins: readonly string[]): MiddlewareHandler {
  const allowed = new Set(origins);
  return async (c, next) => {
    const origin = c.req.header('Origin');
    const ok = origin !== undefined && allowed.has(origin);
    c.header('Vary', 'Origin', { append: true });
    if (ok) {
      c.header('Access-Control-Allow-Origin', origin);
      c.header('Access-Control-Allow-Credentials', 'true');
    }
    if (c.req.method === 'OPTIONS' && origin !== undefined && c.req.header('Access-Control-Request-Method')) {
      if (!ok) {
        return errorBody(c, 403, 'forbidden', 'Origin not allowed');
      }
      c.header('Access-Control-Allow-Methods', CORS_METHODS);
      c.header('Access-Control-Allow-Headers', CORS_HEADERS);
      c.header('Access-Control-Max-Age', CORS_MAX_AGE);
      return c.body(null, 204);
    }
    await next();
    return undefined;
  };
}
