import type { AsUserOptions } from './db.ts';
import { ApiError } from './errors.ts';
import type { RequestState } from './http/context.ts';

/** The logged-in user of a request. */
export interface CurrentUser {
  id: string;
  email: string;
  /** The user confirmed their email address (docs/auth/authentication.md). */
  emailVerified: boolean;
  /** Theirs to change (docs/auth/account.md), or a login provider's; empty when not given. */
  name: string;
  /** The picture's address, or null. External mode: null. */
  image: string | null;
  /** The user's app roles (ub.users.role, e.g. `admin`), sorted. Given in SQL or by an admin (docs/auth/authentication.md). */
  roles: string[];
  /** Two-factor authentication is on for the account: logins ask for a code (docs/auth/two-factor.md). */
  twoFactor: boolean;
}

/** Session flags passed to PostgreSQL by the request database and internal routes. */
export function sqlOptions(state: RequestState): AsUserOptions {
  return { twoFactor: state.twoFactorPassed, roles: state.tokenRoles };
}

/** The logged-in user, or a 401 `unauthorized` error. */
export function requireUser(state: RequestState): CurrentUser {
  if (!state.user) {
    throw ApiError.unauthorized();
  }
  return state.user;
}

/** Whether the logged-in user has this role: false for a visitor. Like `ub.has_role()` in SQL. */
export function hasRole(state: RequestState, role: string): boolean {
  return state.user?.roles.includes(role) ?? false;
}

/**
 * The logged-in user if they have this role: else a 401 `unauthorized` (not logged in) or 403 `forbidden` error. For
 * project routes, like `ub.require_role()` in SQL (docs/auth/authentication.md, "Roles").
 */
export function requireRole(state: RequestState, role: string): CurrentUser {
  const user = requireUser(state);
  if (!hasRole(state, role)) {
    throw new ApiError(403, 'forbidden', `This needs the ${role} role`);
  }
  return user;
}
