import type { Context } from 'hono';

import type { AsUserOptions } from './db.ts';
import { ApiError } from './errors.ts';

/** The logged-in user of a request. */
export interface CurrentUser {
  id: string;
  email: string;
  /** The user confirmed their email address (docs/authentication.md). */
  emailVerified: boolean;
  /** The user's app roles (ub_auth.user_roles, e.g. `admin`), sorted. Given from SQL only (docs/authentication.md). */
  roles: string[];
  /** Two-factor authentication is on for the account: logins ask for a code (docs/two-factor.md). */
  twoFactor: boolean;
}

/** Hono environment of a Unobase app: `c.get('user')` is the logged-in user, or null. */
export interface UnobaseEnv {
  Variables: {
    user: CurrentUser | null;
    /** The request's session passed a second step: a two-factor code or a passkey (docs/two-factor.md). */
    twoFactorPassed: boolean;
    /** External mode (docs/external-auth.md): the token's roles, for SQL. Null in default mode. */
    tokenRoles: string[] | null;
  };
}

/**
 * What SQL knows of the request's session besides its user: pass it to `db.asUser` in a project route, so that
 * `ub_auth.two_factor()` and, in external mode, `ub_auth.has_role()` work as in `/rpc`.
 *
 *   await db.asUser(user.id, (sql) => sql`…`, sqlOptions(c));
 */
export function sqlOptions(c: Context<UnobaseEnv>): AsUserOptions {
  return { twoFactor: c.get('twoFactorPassed'), roles: c.get('tokenRoles') };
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
