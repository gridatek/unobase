import type { Feature } from '@unobase/core';
import '@unobase/rpc';

import { argumentsCheck } from './arguments.ts';
import { ambiguousRoutes, compareRoutes, loadProjectSpec, ProjectSpecError } from './project.ts';
import { resultsCheck } from './results.ts';
import { fixedSpec, openApiRoutes } from './routes.ts';

/**
 * The openapi feature (docs/database/openapi.md): the project's spec checked at startup, and in dev mode `/api/openapi.json` and
 * `/api/docs`, with the SQL functions of the rpc feature, whose results are checked against their types. In both modes, the
 * arguments of the project's routes are checked against its spec before their code runs.
 */
export function openapi(): Feature {
  return {
    name: 'openapi',
    needs: ['rpc'],
    // Dev mode only; open so that outside dev mode it answers 404 to everyone.
    isOpen: (path) => path === '/api/openapi.json' || path === '/api/docs',
    setup(backend) {
      // The project's own spec: refuse to start when it breaks a rule, in both modes.
      loadProjectSpec(backend.config.api.spec, fixedSpec());
      if (backend.config.devMode) backend.checkResult = resultsCheck(backend.db, backend.functions!);
    },
    routes({ app, config, db, functions }) {
      if (config.devMode) openApiRoutes(app, db, functions!, config.api.spec);
    },
    last({ app, config }) {
      const framework = fixedSpec();
      const project = loadProjectSpec(config.api.spec, framework);
      if (!project) return;
      const check = argumentsCheck(config.api.spec, project, framework);
      app.use(async (c, next) => {
        await check(c.req);
        await next();
      });
    },
    start({ config, log, projectRoutes }) {
      const project = loadProjectSpec(config.api.spec, fixedSpec());
      if (project) {
        const problems = ambiguousRoutes(project, projectRoutes().filter((route) => route.method !== 'ALL'));
        if (problems.length > 0) throw new ProjectSpecError(config.api.spec, problems);
        // A route for every method, or a middleware: Hono doesn't tell which.
        const all = ambiguousRoutes(project, projectRoutes().filter((route) => route.method === 'ALL'));
        for (const warning of new Set(all)) log(`warning: openapi.yaml: ${warning}`);
      }
      // The project's routes and its spec in step: only warnings.
      if (!config.devMode) return;
      for (const warning of compareRoutes(project, projectRoutes())) {
        log(`warning: ${warning}`);
      }
    },
  };
}
