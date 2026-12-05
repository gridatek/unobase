/**
 * The demo backend on Node: the Unobase server (auth, RPC, storage) plus the project's own routes.
 * Same configuration and behavior as the Java backend in ../backend (see docs/backend-node.md).
 *
 * Run: nx run demo-backend-node:serve (after nx run demo:up)
 */
import { resolve } from 'node:path';

import { ApiError, requireUser, start } from '@unobase/server';

await start({
  // Local defaults, the same as ../backend/src/main/resources/application.yml. Environment variables win.
  defaults: {
    UB_BACKEND_PORT: '10101',
    UB_DB_HOST: 'localhost',
    UB_DB_PORT: '10102',
    UB_DB_NAME: 'demo',
    UB_DB_APP_USER: 'demo_app',
    UB_DB_APP_PASSWORD: 'demo_app_local',
    UB_ENV: 'local',
    UB_DB_LOCATION: resolve(import.meta.dirname, '../../db'),
    UB_API_LOCATION: resolve(import.meta.dirname, '../../api'),
  },

  // The project's routes, described in ../../api/openapi.yaml (docs/openapi.md, "Custom endpoints"), like the Java
  // backend's ProjectStatsController.java.
  configure: (app, { db, jobs }) => {
    // A code handler (docs/jobs.md), like the Java backend's ProjectJobs.java: enqueued when a project is created
    // (db/functions/R__1_080_project_jobs.sql), run as its owner, so RLS applies. A real project would send an email.
    jobs.handle('announce_project', async (job) => {
      const { id } = job.payload as { id: string };
      const [project] = await job.db((sql) => sql`SELECT name FROM private.projects WHERE id = ${id}`);
      if (project) console.log(`Demo: project "${project.name}" created`);
    });

    // Requires a logged-in user, and runs as that user, so RLS applies: the count only includes the user's projects.
    app.get('/custom/project-stats', async (c) => {
      const user = requireUser(c);
      const [row] = await db.asUser(user.id, (sql) => sql`SELECT count(*) AS count FROM private.projects`);
      return c.json({ projectCount: Number(row!.count) });
    });

    // A path parameter. Another user's project is invisible (RLS): the same 404 as a project that doesn't exist.
    app.get('/custom/projects/:id', async (c) => {
      const user = requireUser(c);
      const [project] = await db.asUser(
        user.id,
        (sql) => sql`SELECT id, name FROM private.projects WHERE id::text = ${c.req.param('id')}`,
      );
      if (!project) throw ApiError.notFound('No such project');
      return c.json({ id: project.id, name: project.name });
    });
  },
});
