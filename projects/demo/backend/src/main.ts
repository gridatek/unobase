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

const app = new Hono();
const unobase = await mountUnobase(app, {
  // Its settings, read by itself (docs/get-started/backend.md): backend/config.yaml, which unobase backend-config writes
  // from unobase/unobase.yaml, one environment's (nx serve writes the local one first). Never unobase.yaml itself.
  features: [
    auth(),
    rpc(),
    storage(),
    realtime(),
    jobs({
      handlers: {
        // A code handler (docs/features/jobs.md): enqueued when a project is created
        // (db/functions/R__2_080_project_jobs.sql), run as its owner. A real project would send an email.
        announce_project: async (job) => {
          const { id } = job.payload as { id: string };
          const [project] = await job.db((sql) => sql<Pick<Tables<'projects'>, 'name'>[]>`
            SELECT name FROM public.projects WHERE id = ${id} AND owner_id = ub.user_id()`);
          if (project) console.log(`Demo: project "${project.name}" created`);
        },
      },
    }),
    email(),
    openapi(),
    admin(),
  ],
  // This backend's own routes visitors may call; any other needs a login.
  publicRoutes: ['/api/rpc/hello'],
});

app.onError(unobaseErrorHandler(unobase));
app.notFound((c) => c.json({ error: 'not_found', message: 'Not found' }, 404));

// An RPC function moved to code (docs/contributing/architecture.md, "Where the logic lives"): it
// replaces the SQL function fn.hello, with the same request and response. Visitors may call it (publicRoutes, above), as
// the function's @public said.
app.post('/api/rpc/hello', async (c) => {
  // Every argument has a default: the body may be empty.
  const { name = 'world' } = (JSON.parse((await c.req.text()).trim() || '{}') ?? {}) as { name?: unknown };
  if (typeof name !== 'string') throw ApiError.badRequest('invalid_input', 'name must be string');
  c.header('X-Demo-Implementation', 'node');
  return c.json(`Hello, ${name}!`);
});

// Requires a logged-in user, and runs as that user: their own projects only.
app.get('/api/project-stats', async (c) => {
  const [row] = await c.var.unobase.db.transaction(
    (sql) => sql`SELECT count(*) AS count FROM public.projects WHERE owner_id = ub.user_id()`,
  );
  return c.json<ProjectStats>({ projectCount: Number(row!.count) });
});

// A path parameter. Another user's project: the same 404 as a project that doesn't exist.
app.get('/api/projects/:id', async (c) => {
  const [project] = await c.var.unobase.db.transaction(
    (sql) => sql<Pick<Tables<'projects'>, 'id' | 'name'>[]>`
      SELECT id, name FROM public.projects
      WHERE id::text = ${c.req.param('id')} AND owner_id = ub.user_id()`,
  );
  if (!project) throw ApiError.notFound('No such project');
  return c.json<ProjectSummary>({ id: project.id, name: project.name });
});

const server = createServer(getRequestListener(app.fetch));
await unobase.start(server);
server.listen(unobase.config.port, () => {
  unobase.log('listening on port ' + unobase.config.port);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    // The requests in progress are answered, then the database closes.
    server.close(() => void unobase.close());
    void unobase.stop();
  });
}
