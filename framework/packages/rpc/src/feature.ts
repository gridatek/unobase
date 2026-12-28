import type { Feature, FeatureContext, Sql } from '@unobase/core';
import { createOwnConnection, NO_SESSIONS, type PoolDb } from '@unobase/core/internal';

import { functionsFromNode } from './call.ts';
import { FunctionRegistry } from './registry.ts';
import { rpcRoutes } from './routes.ts';

declare module '@unobase/core' {
  interface FeatureContext {
    /** The exposed SQL functions (the rpc feature). */
    functions?: FunctionRegistry;
    /** Told each result of a function, its JSON: the openapi feature's, in dev mode. */
    checkResult?: (name: string, json: string) => Promise<void>;
  }
}

/**
 * The rpc feature (docs/contributing/architecture.md, "Where the logic lives"): `POST /api/rpc/<name>` calls the SQL function
 * `fn.<name>` as the user, who must be logged in, except with `@public` in its comment. And `ub.db.fn.<name>()`, the
 * same from the backend's code, which decides who may call it.
 */
export function rpc(): Feature {
  const connections = new WeakMap<FeatureContext, Sql>();
  return {
    name: 'rpc',
    // The routes check it, per function.
    isOpen: (path) => path === '/api/rpc' || path.startsWith('/api/rpc/'),
    setup(backend) {
      // Prod: read once, a deploy restarts the backend. Dev: pick up new and changed functions after a migrate, on a
      // connection of its own: `ub.db.fn` may ask in a transaction, which holds one of the pool.
      const own = backend.config.devMode ? createOwnConnection(backend.config.db, 'unobase-functions') : undefined;
      if (own) connections.set(backend, own);
      backend.functions = new FunctionRegistry(own ? { sql: own } : backend.db, { checkIntervalMs: own ? 1000 : null });
      const db = backend.db as PoolDb;
      db.fn = functionsFromNode(backend.functions, db);
    },
    routes({ app, config, db, functions, checkResult, sessions }) {
      // Without the auth feature nobody can log in: as for the access rule, each function decides.
      rpcRoutes(app, functions!, db, {
        loginRequired: sessions !== NO_SESSIONS,
        checkResult,
        timeoutSeconds: config.functionTimeoutSeconds,
      });
    },
    // Read now: the log says what is exposed, what is open and which hints are none before anyone calls.
    async start({ functions }) {
      await functions!.all();
    },
    // A request already running can still call db.fn after stop().
    async close(backend) {
      await connections.get(backend)?.end({ timeout: 1 });
    },
  };
}
