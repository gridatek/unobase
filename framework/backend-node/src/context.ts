import type { Context } from 'hono';

import { ApiError } from './errors.ts';

/** The logged-in user of a request (CurrentUser.java). */
export interface CurrentUser {
  id: string;
  email: string;
  /** The user confirmed their email address (docs/authentication.md). */
  emailVerified: boolean;
}

/** Hono environment of a Unobase app: `c.get('user')` is the logged-in user, or null. */
export interface UnobaseEnv {
  Variables: {
    user: CurrentUser | null;
  };
}

/** The logged-in user, or a 401 `unauthorized` error. */
export function requireUser(c: Context<UnobaseEnv>): CurrentUser {
  const user = c.get('user');
  if (!user) {
    throw ApiError.unauthorized();
  }
  return user;
}
