import { createRuntime, type UnobaseOptions, type Unobase } from './backend.ts';
import { type CurrentUser, requireRole, requireUser, sqlOptions } from './context.ts';
import type { Db, TransactionSql } from './db.ts';
import type { RequestState } from './http/context.ts';
import type { RouteInfo } from './http/router.ts';

/** A transaction as the signed-in caller. The application pool is deliberately absent. */
export interface RequestDb {
  transaction<T>(work: (sql: TransactionSql) => Promise<T>): Promise<T>;
}

export interface UnobaseRequestContext extends RequestState {
  requireUser(): CurrentUser;
  requireRole(role: string): CurrentUser;
  readonly db: RequestDb;
}

export function requestContext(db: Db, state: RequestState): UnobaseRequestContext {
  return {
    ...state,
    requireUser: () => requireUser(state),
    requireRole: (role) => requireRole(state, role),
    db: {
      async transaction(work) {
        return db.asUser(requireUser(state).id, work, sqlOptions(state));
      },
    },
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
