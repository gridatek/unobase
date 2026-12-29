/**
 * The demo backend on Node: Hono with every Unobase feature (auth, rpc, storage, realtime, jobs, email, openapi,
 * admin) through @unobase/hono, plus the project's own routes. See docs/get-started/backend.md.
 *
 * Run: nx run demo-backend:serve (after unobase up)
 */
import { createServer } from 'node:http';

import { ApiError } from '@unobase/core';
import { getRequestListener } from '@hono/node-server';
import { unobaseErrorHandler, mountUnobase } from '@unobase/hono';
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import { storage } from '@unobase/storage';
import { realtime } from '@unobase/realtime';
import { jobs } from '@unobase/jobs';
import { email } from '@unobase/email';
import { openapi } from '@unobase/openapi';
import { admin } from '@unobase/admin';
import { Hono } from 'hono';

// The types shared with the frontend: the database's, by unobase types, and what the routes below answer.
import type { ProjectStats, ProjectSummary } from '../../shared/routes.ts';
import type { Tables } from '../../shared/types.ts';
import { channels } from './channels.ts';

const app = new Hono();
const ub = await mountUnobase(app, {
  // Its settings, read by itself (docs/get-started/backend.md): backend/config.yaml, which unobase backend-config writes
  // from unobase/unobase.yaml, one environment's (nx serve writes the local one first). Never unobase.yaml itself.
  features: [
    auth(),
    rpc(),
    storage({
      allowUnbucketed: true, // The demo also has an ordinary file manager.
      buckets: {
        avatars: { public: true, temporary: true, maxFileSizeMb: 5, image: { width: 256, height: 256 } },
      },
    }),
    realtime(channels),
    jobs({
      handlers: {
        // A code handler (docs/features/jobs.md): enqueued when a project is created
        // (db/functions/R__2_080_project_jobs.sql), run as its owner. A real project would send an email.
        announce_project: async (job, ub) => {
          const { id } = job.payload as { id: string };
          const [project] = await ub.db.transaction((sql) => sql<Pick<Tables<'projects'>, 'name'>[]>`
            SELECT name FROM public.projects WHERE id = ${id} AND owner_id = ub.user_id()`);
          if (project) console.log(`Demo: project "${project.name}" created`);
        },
      },
    }),
    email(),
    openapi(),
    admin(),
  ],
});

app.onError(unobaseErrorHandler(ub));
app.notFound((c) => c.json({ error: 'not_found', message: 'Not found' }, 404));

// Requires a logged-in user, and runs as that user: their own projects only.
app.get('/api/project-stats', async (c) => {
  const [row] = await ub.db.transaction(
    (sql) => sql`SELECT count(*) AS count FROM public.projects WHERE owner_id = ub.user_id()`,
  );
  return c.json<ProjectStats>({ projectCount: Number(row!.count) });
});

// A path parameter. Another user's project: the same 404 as a project that doesn't exist.
app.get('/api/projects/:id', async (c) => {
  const [project] = await ub.db.transaction(
    (sql) => sql<Pick<Tables<'projects'>, 'id' | 'name'>[]>`
      SELECT id, name FROM public.projects
      WHERE id::text = ${c.req.param('id')} AND owner_id = ub.user_id()`,
  );
  if (!project) throw ApiError.notFound('No such project');
  return c.json<ProjectSummary>({ id: project.id, name: project.name });
});

const server = createServer(getRequestListener(app.fetch));
await ub.start(server);
server.listen(ub.config.port, () => {
  ub.log('listening on port ' + ub.config.port);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    // The requests in progress are answered, then the database closes.
    server.close(() => void ub.close());
    void ub.stop();
  });
}
