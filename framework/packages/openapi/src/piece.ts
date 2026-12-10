import type { Piece } from '@unobase/core';
import '@unobase/rpc';

import { compareRoutes, loadProjectSpec, namingWarnings } from './project.ts';
import { fixedSpec, openApiRoutes } from './routes.ts';

/**
 * The openapi piece (docs/database/openapi.md): the project's spec checked at startup, and in dev mode `/openapi.json` and
 * `/docs`, with the SQL functions of the rpc piece.
 */
export function openapi(): Piece {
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
      const spec = loadProjectSpec(config.api.spec, fixedSpec());
      // And its JSON names, camelCase like the framework's (docs/get-started/backend.md, "Endpoints").
      for (const warning of [...compareRoutes(spec, projectRoutes()), ...namingWarnings(spec)]) log(`warning: ${warning}`);
    },
  };
}
