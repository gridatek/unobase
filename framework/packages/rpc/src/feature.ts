import type { Feature } from '@unobase/core';
import { NO_SESSIONS } from '@unobase/core/internal';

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
 * `fn.<name>` as the user, who must be logged in, except with `@public` in its comment.
 */
export function rpc(): Feature {
  return {
    name: 'rpc',
    // The routes check it, per function; for a project's route on /api/rpc/<name>, core does (publicRoutes).
    isOpen: (path) => path === '/api/rpc' || path.startsWith('/api/rpc/'),
    setup(backend) {
      // Dev: pick up new and changed functions after a migrate. Prod: read once, a deploy restarts the backend.
      backend.functions = new FunctionRegistry(backend.db, { checkIntervalMs: backend.config.devMode ? 1000 : null });
    },
    routes({ app, config, db, functions, checkResult, projectRoutes, sessions }) {
      // Without the auth feature nobody can log in: as for the access rule, each function decides.
      rpcRoutes(app, functions!, db, {
        projectRoutes,
        loginRequired: sessions !== NO_SESSIONS,
        checkResult,
        timeoutSeconds: config.functionTimeoutSeconds,
      });
    },
    // Read now: the log says what is exposed, what is open and which hints are none before anyone calls.
    async start({ functions }) {
      await functions!.all();
    },
  };
}
