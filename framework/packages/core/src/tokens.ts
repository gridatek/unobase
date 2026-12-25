import { createHash } from 'node:crypto';

import type { UnobaseConfig } from './config.ts';
import type { Context } from './http/context.ts';
import { getCookie } from './http/cookie.ts';

/** The SHA-256 of a token, in lowercase hex. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * The same key for a session whether its token came from the cookie (`<token>.<signature>`, maybe URL-encoded) or
 * from `Authorization: Bearer <token>`: the SHA-256 of the token. Used to close the realtime connections of a session
 * at logout.
 */
export function sessionKey(token: string): string {
  return hashToken(plainToken(token));
}

/**
 * The session's token as the database has it: Better Auth's own cookie (a social login's) holds `<token>.<signature>`,
 * maybe URL-encoded; ours, and a Bearer token, the token.
 */
export function plainToken(token: string): string {
  let value = token;
  try {
    value = decodeURIComponent(token);
  } catch {
    // not encoded
  }
  return value.split('.')[0]!;
}

/** Whether the request carries `Authorization: Bearer <token>`: a token the caller chose to send. */
export function hasBearer(c: Context): boolean {
  const header = c.req.header('Authorization');
  return !!header && header.slice(0, 7).toLowerCase() === 'bearer ' && header.slice(7).trim() !== '';
}

/**
 * Whether the session cookie counts: when the page asking is the app's. A browser sends it for any page of the same
 * site, another subdomain's too (SameSite=Lax compares sites, not origins). The app's origins: `frontend.url`'s,
 * `backend.url`'s, `cors-origins`' and the address asked (`host`). No `Origin`: a link, or no browser.
 */
export function cookieCounts(
  origin: string | null | undefined,
  host: string | undefined,
  { appUrl, backendUrl, cors }: UnobaseConfig,
): boolean {
  if (!origin || cors.origins.includes(origin)) return true;
  // `null`: a page without an origin (a sandboxed frame, a file).
  if (!URL.canParse(origin)) return false;
  return new URL(origin).host === host || [appUrl, backendUrl].some((url) => new URL(url).origin === origin);
}

/** The session token of a request: `Authorization: Bearer <token>` first, then the session cookie ({@link cookieCounts}). */
export function readToken(c: Context, config: UnobaseConfig): string | null {
  const header = c.req.header('Authorization');
  if (header && header.slice(0, 7).toLowerCase() === 'bearer ') {
    return header.slice(7).trim();
  }
  if (!cookieCounts(c.req.header('Origin'), new URL(c.req.url).host, config)) return null;
  return getCookie(c, config.auth.cookieName) ?? null;
}
