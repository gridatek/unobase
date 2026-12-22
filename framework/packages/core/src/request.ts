import type { IncomingMessage, ServerResponse } from 'node:http';

import { createRuntime, type UnobaseOptions, type Unobase } from './backend.ts';
import { type CurrentUser, hasRole, requireRole, requireUser, sqlOptions } from './context.ts';
import type { Db, TransactionSql } from './db.ts';
import type { RequestState } from './http/context.ts';
import { sendResponse, toRequest } from './http/node.ts';
import type { RouteInfo } from './http/router.ts';

/** A transaction as the signed-in caller. The application pool is deliberately absent. */
export interface RequestDb {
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

export function requestContext(db: Db, state: RequestState): UnobaseRequestContext {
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
        return db.asUser(requireUser(state).id, work, sqlOptions(state));
      },
    },
  };
}

/** Node middleware shared by Express and Nest. Leave the body untouched for application routes. */
export function nodeMiddleware(unobase: Unobase) {
  return async (
    req: IncomingMessage & { originalUrl?: string; unobase?: UnobaseRequestContext },
    res: ServerResponse,
    next: (error?: unknown) => void,
  ) => {
    try {
      const handled = await unobase.handle(toRequest(req, res), {
        remoteAddress: req.socket.remoteAddress,
        sent: req.originalUrl ?? req.url,
      });
      if (handled.response) {
        await sendResponse(res, handled.response, req.method);
        return;
      }
      req.unobase = requestContext(unobase.db, handled.state);
      for (const [name, value] of handled.headers) res.appendHeader(name, value);
    } catch (error) {
      next(error);
      return;
    }
    next();
  };
}

/** For frameworks without a ready hook. Mount first, discover the project's routes at start. */
export async function mountRuntime(
  options: UnobaseOptions,
  mount: (backend: Unobase) => void,
  routes: () => RouteInfo[],
) {
  const backend = await createRuntime(options, routes);
  try {
    mount(backend);
  } catch (error) {
    await backend.close();
    throw error;
  }
  return backend;
}
