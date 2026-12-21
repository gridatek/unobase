import type { Server } from 'node:http';

import { createUnobase, type BackendOptions, type Unobase } from './backend.ts';
import { type CurrentUser, requireRole, requireUser, sqlOptions } from './context.ts';
import type { Db, TransactionSql } from './db.ts';
import type { RequestState } from './http/context.ts';
import type { RouteInfo } from './http/router.ts';

/** A transaction as the signed-in caller. The application pool is deliberately absent. */
export interface RequestDb {
  run<T>(work: (sql: TransactionSql) => Promise<T>): Promise<T>;
}

export interface UnobaseRequest extends RequestState {
  requireUser(): CurrentUser;
  requireRole(role: string): CurrentUser;
  readonly db: RequestDb;
}

export function requestContext(db: Db, state: RequestState): UnobaseRequest {
  return {
    ...state,
    requireUser: () => requireUser(state),
    requireRole: (role) => requireRole(state, role),
    db: {
      async run(work) {
        return db.asUser(requireUser(state).id, work, sqlOptions(state));
      },
    },
  };
}

/** For frameworks without a ready hook. Mount first, discover the project's routes at start. */
export async function installRuntime(
  options: BackendOptions | Unobase,
  mount: (backend: Unobase) => void,
  routes: () => RouteInfo[],
) {
  const backend = 'handle' in options ? options : await createUnobase(options);
  try {
    mount(backend);
  } catch (error) {
    await backend.close();
    throw error;
  }
  return {
    backend,
    start: (server?: Server) => backend.start({ server, routes }),
    close: () => backend.close(),
  };
}
