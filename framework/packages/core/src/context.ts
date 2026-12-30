import type { AsUserOptions, Db, Sql } from './db.ts';
import { ApiError } from './errors.ts';
import type { RequestState } from './http/context.ts';
import { requestState, runAs } from './running.ts';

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
export interface CurrentUserFunctions {
  /** A user is logged in. */
  isAuthenticated(): boolean;
  /** A visitor: nobody is logged in. */
  isAnonymous(): boolean;
  /** The session passed a second step: a two-factor code, or a passkey (docs/auth/two-factor.md). */
  twoFactor(): boolean;

  /** The logged-in user, or null for a visitor, who only reaches the routes of `publicRoutes`. */
  getCurrentUser(): CurrentUser | null;
  /** The id of the admin who is acting as this user (docs/features/admin.md), or null. */
  impersonatedBy(): string | null;
  /** The logged-in user; a visitor gets a 401. */
  getCurrentUserOrThrow(): CurrentUser;

  /** The logged-in user has this role; false for a visitor. */
  hasRole(role: string): boolean;
  /** Stops anyone without this role: a 401 for a visitor, a 403 for a user. */
  hasRoleOrThrow(role: string): void;
}

/** They answer for the request in progress, of the backend that has this pool. */
export function currentUserFunctions(pool: Sql): CurrentUserFunctions {
  const state = (asks: string) => requestState(`ub.${asks}`, pool);
  return {
    isAuthenticated: () => state('isAuthenticated()').user !== null,
    isAnonymous: () => state('isAnonymous()').user === null,
    twoFactor: () => state('twoFactor()').twoFactorPassed,
    impersonatedBy: () => state('impersonatedBy()').impersonatedBy,
    getCurrentUser: () => state('getCurrentUser()').user,
    getCurrentUserOrThrow: () => getCurrentUserOrThrow(state('getCurrentUserOrThrow()')),
    hasRole: (role) => hasRole(state('hasRole()'), role),
    hasRoleOrThrow: (role) => hasRoleOrThrow(state('hasRoleOrThrow()'), role),
  };
}

/** Session flags passed to PostgreSQL by the request database and internal routes. */
export function sqlOptions(state: RequestState): AsUserOptions {
  return { twoFactor: state.twoFactorPassed, roles: state.tokenRoles, impersonatedBy: state.impersonatedBy };
}

/** Runs code for this caller: `ub` answers for them, and `ub.db.transaction` is theirs, within these limits. */
export function runAsCaller<T>(db: Db, state: RequestState, limits: Omit<AsUserOptions, 'twoFactor' | 'roles' | 'impersonatedBy'>, work: () => T): T {
  const transaction: Db['transaction'] = (queries) =>
    db.asUser(state.user?.id ?? null, queries, { ...sqlOptions(state), ...limits });
  return runAs({ pool: db.sql, state, transaction }, work);
}

/** The logged-in user, or a 401 `unauthorized` error. */
export function getCurrentUserOrThrow(state: RequestState): CurrentUser {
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
 * Nothing for a user with this role: else a 401 `unauthorized` (not logged in) or 403 `forbidden` error. For project
 * routes, like `ub.has_role_or_throw()` in SQL (docs/auth/authentication.md, "Roles").
 */
export function hasRoleOrThrow(state: RequestState, role: string): void {
  getCurrentUserOrThrow(state);
  if (!hasRole(state, role)) {
    throw new ApiError(403, 'forbidden', `This needs the ${role} role`);
  }
}
