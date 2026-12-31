import { errorBody } from './errors.ts';
import type { Handler } from './http/router.ts';

/**
 * Cross-origin requests from the allowed origins (config.cors.origins: `cors-origins`', and `frontend.url`'s when it
 * differs from `backend.url`'s; docs/deploy/README.md), with these rules:
 *
 * - an allowed origin gets `Access-Control-Allow-Origin` and `-Allow-Credentials` on every response, errors included;
 * - a preflight (`OPTIONS` with `Access-Control-Request-Method`) is answered here, before the login check: 204 with the
 *   allowed methods and headers for an allowed origin, 403 otherwise;
 * - everything else passes through unchanged. No origins (everything on the backend's origin): no CORS at all.
 */

const CORS_METHODS = 'GET, QUERY, POST, PUT, PATCH, DELETE';
// If-None-Match, If-Range and Range: a part of a file, or one the app has already (docs/features/storage.md).
// Tus-Resumable and Upload-*: an upload in parts (the same page).
// X-Captcha-Response: Better Auth's captcha plugin (docs/auth/plugins.md).
// Idempotency-Key: a call that can be sent again (docs/get-started/backend.md).
const CORS_HEADERS =
  'Accept, Authorization, Content-Type, Idempotency-Key, If-None-Match, If-Range, Range, Tus-Resumable, Upload-Length, Upload-Metadata, Upload-Offset, X-Captcha-Response';
const CORS_MAX_AGE = '3600';

/** `scheme://host[:port]`, as a browser sends it in `Origin`: no path, no trailing slash, no default port. */
export function isOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === value;
  } catch {
    return false;
  }
}

export function cors(origins: readonly string[]): Handler {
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

/**
 * Any origin, without credentials: the login server's endpoints that apps on other origins call from the browser with
 * a token or a code, never a cookie (docs/auth/login-server.md). Before `cors()`, which then leaves them alone.
 */
export function openCors(paths: readonly string[]): Handler {
  const open = new Set(paths);
  return async (c, next) => {
    if (!open.has(c.req.path)) {
      await next();
      return undefined;
    }
    if (c.req.method === 'OPTIONS' && c.req.header('Access-Control-Request-Method')) {
      c.header('Access-Control-Allow-Origin', '*');
      c.header('Access-Control-Allow-Methods', 'GET, POST');
      c.header('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      c.header('Access-Control-Max-Age', CORS_MAX_AGE);
      return c.body(null, 204);
    }
    await next();
    c.res?.headers.set('Access-Control-Allow-Origin', '*');
    c.res?.headers.delete('Access-Control-Allow-Credentials');
    return undefined;
  };
}
