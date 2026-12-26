import type { Feature } from '@unobase/core';
import '@unobase/rpc';

import { resultsCheck } from './results.ts';
import { openApiRoutes } from './routes.ts';

/**
 * The openapi feature (docs/database/openapi.md), for dev mode only: `/api/openapi.json` and `/api/docs`, with the SQL
 * functions of the rpc feature, whose results are checked against their types.
 */
export function openapi(): Feature {
  return {
    name: 'openapi',
    needs: ['rpc'],
    // Open so that outside dev mode it answers 404 to everyone.
    isOpen: (path) => path === '/api/openapi.json' || path === '/api/docs',
    setup(backend) {
      if (backend.config.devMode) backend.checkResult = resultsCheck(backend.db, backend.functions!);
    },
    routes(backend) {
      if (backend.config.devMode) openApiRoutes(backend);
    },
  };
}
