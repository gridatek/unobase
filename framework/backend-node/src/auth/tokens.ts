import { createHash, randomBytes } from 'node:crypto';

import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';

/** A new session token: 32 random bytes, base64url without padding (like AuthService.java). */
export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

/** What is stored in `ub_auth.sessions.token_hash`: the SHA-256 of the token, in lowercase hex. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** The session token of a request: `Authorization: Bearer <token>` first, then the session cookie. */
export function readToken(c: Context, cookieName: string): string | null {
  const header = c.req.header('Authorization');
  if (header && header.slice(0, 7).toLowerCase() === 'bearer ') {
    return header.slice(7).trim();
  }
  return getCookie(c, cookieName) ?? null;
}
