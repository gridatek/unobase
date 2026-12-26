import type { AsUserOptions, Db, TransactionSql } from './db.ts';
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

/** Transactions as whoever is calling. The application pool is deliberately absent. */
export interface RequestDb {
  /**
   * Runs `work` as the request's caller: `ub.user_id()` is the logged-in user, null for a visitor, who only reaches the
   * routes of `publicRoutes`. Inside another one, it is part of it.
   *
   * Each query runs `backend.function-timeout-seconds` at most (a 504), and a request that only reads (GET, QUERY) is
   * stopped when its caller leaves.
   */
  transaction<T>(work: (sql: TransactionSql) => Promise<T>): Promise<T>;
}

export interface UnobaseRequestContext extends RequestState {
  /** A user is logged in. `ub.is_authenticated()` in SQL. */
  isAuthenticated(): this is { user: CurrentUser };
  /** A visitor: nobody is logged in. `ub.is_anonymous()` in SQL. */
  isAnonymous(): boolean;
  /**
   * The logged-in user has this role; false for a visitor. `ub.has_role()` in SQL. A boolean, not `this is` as above:
   * after a no, TypeScript would conclude that nobody is logged in. For the user too: `requireRole`.
   */
  hasRole(role: string): boolean;
  /** The logged-in user; refuses a visitor (401). */
  requireUser(): CurrentUser;
  /** The logged-in user, with this role; refuses anyone else (401, 403). `ub.require_role()` in SQL. */
  requireRole(role: string): CurrentUser;
  readonly db: RequestDb;
}

/** Who is calling, for the project's routes. `limits`: of the queries of its transactions. */
export function requestContext(
  db: Db,
  state: RequestState,
  limits: Required<Pick<AsUserOptions, 'timeoutSeconds'>> & Pick<AsUserOptions, 'signal'>,
): UnobaseRequestContext {
  return {
    ...state,
    // A method, not an arrow function: TypeScript wants it for `this is`. It reads `state`, so it works on its own too.
    isAuthenticated(): this is { user: CurrentUser } {
      return state.user !== null;
    },
    isAnonymous: () => state.user === null,
    hasRole: (role) => hasRole(state, role),
    requireUser: () => requireUser(state),
    requireRole: (role) => requireRole(state, role),
    db: {
      async transaction(work) {
        try {
          return await db.asUser(state.user?.id ?? null, work, { ...sqlOptions(state), ...limits });
        } catch (error) {
          // Stopped because nobody waits for the answer: not an error to look into.
          if (limits.signal?.aborted && (error as { code?: unknown }).code === '57014') {
            throw new ApiError(499, 'http_error', 'The caller left before the answer');
          }
          throw error;
        }
      },
    },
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
