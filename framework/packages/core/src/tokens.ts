import { createHash, randomBytes } from 'node:crypto';

import type { Context } from './http/context.ts';
import { getCookie } from './http/cookie.ts';

/** A new random token for a link sent by email: 32 random bytes, base64url without padding. */
export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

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

/** The session token of a request: `Authorization: Bearer <token>` first, then the session cookie. */
export function readToken(c: Context, cookieName: string): string | null {
  const header = c.req.header('Authorization');
  if (header && header.slice(0, 7).toLowerCase() === 'bearer ') {
    return header.slice(7).trim();
  }
  return getCookie(c, cookieName) ?? null;
}
