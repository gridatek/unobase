/**
 * The demo backend on Node: the Monobase server (auth, RPC, storage) plus the project's own routes.
 * Same configuration and behavior as the Java backend in ../backend (see docs/backend-node.md).
 *
 * Run: nx run demo-backend-node:serve (after nx run demo:up)
 */
import { resolve } from 'node:path';

import { requireUser, start } from '@monobase-dev/server';

await start({
  // Local defaults, the same as ../backend/src/main/resources/application.yml. Environment variables win.
  defaults: {
    BACKEND_PORT: '10101',
    DB_HOST: 'localhost',
    DB_PORT: '10102',
    DB_NAME: 'demo',
    DB_APP_USER: 'demo_app',
    DB_APP_PASSWORD: 'demo_app_local',
    MONOBASE_ENV: 'local',
    MONOBASE_DB_LOCATION: resolve(import.meta.dirname, '../../db'),
  },

  configure: (app, { db }) => {
    // Example of a project route (ProjectStatsController.java in the Java backend). It requires a logged-in user,
    // and runs as that user, so RLS applies: the count only includes the user's projects.
    app.get('/custom/project-stats', async (c) => {
      const user = requireUser(c);
      const [row] = await db.asUser(user.id, (sql) => sql`SELECT count(*) AS count FROM private.projects`);
      return c.json({ projectCount: Number(row!.count) });
    });
  },
});
