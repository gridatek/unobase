import type { Feature } from '@unobase/core';

import { FunctionRegistry } from './registry.ts';
import { rpcRoutes } from './routes.ts';

declare module '@unobase/core' {
  interface Backend {
    /** The exposed SQL functions (the rpc feature). */
    functions?: FunctionRegistry;
  }
}

/**
 * The rpc feature (docs/contributing/architecture.md, "Where the logic lives"): `POST /rpc/<name>` calls the SQL function
 * `public.<name>` as the user. Open without a session: the function decides who may call it.
 */
export function rpc(): Feature {
  return {
    name: 'rpc',
    isOpen: (path) => path === '/rpc' || path.startsWith('/rpc/'),
    setup(backend) {
      // Dev: pick up new and changed functions after a migrate. Prod: read once, a deploy restarts the backend.
      backend.functions = new FunctionRegistry(backend.db, { checkIntervalMs: backend.config.devMode ? 1000 : null });
    },
    routes({ app, db, functions, projectRoutes }) {
      rpcRoutes(app, functions!, db, projectRoutes);
    },
  };
}
