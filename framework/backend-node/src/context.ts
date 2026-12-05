import type { Context } from 'hono';

import { ApiError } from './errors.ts';

/** The logged-in user of a request (CurrentUser.java). */
export interface CurrentUser {
  id: string;
  email: string;
  /** The user confirmed their email address (docs/authentication.md). */
  emailVerified: boolean;
  /** The user's app roles (ub_auth.user_roles, e.g. `admin`), sorted. Given from SQL only (docs/authentication.md). */
  roles: string[];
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

/**
 * The logged-in user if they have this role: else a 401 `unauthorized` (not logged in) or 403 `forbidden` error. For
 * project routes, like `ub_auth.has_role()` in SQL (docs/authentication.md, "Roles").
 */
export function requireRole(c: Context<UnobaseEnv>, role: string): CurrentUser {
  const user = requireUser(c);
  if (!user.roles.includes(role)) {
    throw new ApiError(403, 'forbidden', `This needs the ${role} role`);
  }
  return user;
}
