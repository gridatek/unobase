import type { Feature } from '@unobase/core';
import '@unobase/rpc';

import { compareRoutes, loadProjectSpec } from './project.ts';
import { fixedSpec, openApiRoutes } from './routes.ts';

/**
 * The openapi feature (docs/database/openapi.md): the project's spec checked at startup, and in dev mode `/openapi.json` and
 * `/docs`, with the SQL functions of the rpc feature.
 */
export function openapi(): Feature {
  return {
    name: 'openapi',
    needs: ['rpc'],
    // Dev mode only; open so that outside dev mode it answers 404 to everyone.
    isOpen: (path) => path === '/openapi.json' || path === '/docs',
    setup({ config }) {
      // The project's own spec: refuse to start when it breaks a rule, in both modes.
      loadProjectSpec(config.api.spec, fixedSpec());
    },
    routes({ app, config, db, functions }) {
      if (config.devMode) openApiRoutes(app, db, functions!, config.api.spec);
    },
    start({ config, log, projectRoutes }) {
      // The project's routes and its spec in step: only warnings.
      if (!config.devMode) return;
      for (const warning of compareRoutes(loadProjectSpec(config.api.spec, fixedSpec()), projectRoutes())) {
        log(`warning: ${warning}`);
      }
    },
  };
}
