import type { AsUserOptions, Sql } from './db.ts';
import { ApiError } from './errors.ts';
import type { RequestState } from './http/context.ts';
import { requestState } from './running.ts';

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

/**
 * Who is calling, in the words of SQL (`ub.has_role()` is `ub.hasRole()`): in a route of the project, and in what it
 * calls. Elsewhere (a job, a script, the startup) there is no session, and they throw.
 */
export interface Caller {
  /** The logged-in user, or null for a visitor, who only reaches the routes of `publicRoutes`. */
  readonly user: CurrentUser | null;
  /** A user is logged in. */
  isAuthenticated(): this is { user: CurrentUser };
  /** A visitor: nobody is logged in. */
  isAnonymous(): boolean;
  /**
   * The logged-in user has this role; false for a visitor. A boolean, not `this is` as above: after a no, TypeScript
   * would conclude that nobody is logged in. For the user too: `requireRole`.
   */
  hasRole(role: string): boolean;
  /** The session passed a second step: a two-factor code, or a passkey (docs/auth/two-factor.md). */
  twoFactor(): boolean;
  /** The logged-in user; refuses a visitor (401). */
  requireUser(): CurrentUser;
  /** The logged-in user, with this role; refuses anyone else (401, 403). */
  requireRole(role: string): CurrentUser;
}

/** Who calls the request being answered by the backend of this pool. */
export function caller(pool: Sql): Caller {
  const state = (asks: string) => requestState(`ub.${asks}`, pool);
  return {
    get user() {
      return state('user').user;
    },
    // A method, not an arrow function: TypeScript wants it for `this is`.
    isAuthenticated(): this is { user: CurrentUser } {
      return state('isAuthenticated()').user !== null;
    },
    isAnonymous: () => state('isAnonymous()').user === null,
    hasRole: (role) => hasRole(state('hasRole()'), role),
    twoFactor: () => state('twoFactor()').twoFactorPassed,
    requireUser: () => requireUser(state('requireUser()')),
    requireRole: (role) => requireRole(state('requireRole()'), role),
  };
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
