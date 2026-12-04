import type { Context } from 'hono';

import { ApiError } from './errors.ts';

/** The logged-in user of a request (CurrentUser.java). */
export interface CurrentUser {
  id: string;
  email: string;
}

/** Hono environment of a Monobase app: `c.get('user')` is the logged-in user, or null. */
export interface MonobaseEnv {
  Variables: {
    user: CurrentUser | null;
  };
}

/** The logged-in user, or a 401 `unauthorized` error. */
export function requireUser(c: Context<MonobaseEnv>): CurrentUser {
  const user = c.get('user');
  if (!user) {
    throw ApiError.unauthorized();
  }
  return user;
}
