/**
 * The demo backend on Node: Hono with every Unobase feature (auth, rpc, storage, realtime, jobs, email, openapi,
 * admin) through @unobase/hono, plus the project's own routes. See docs/get-started/backend.md.
 *
 * Run: nx run demo-backend:serve (after unobase up)
 */
import { createServer } from 'node:http';
import { resolve } from 'node:path';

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

// The project's types, shared with the frontend (shared/types.ts): unobase types.
import type { ProjectRow } from '../../shared/types.ts';

const app = new Hono();
const unobase = await mountUnobase(app, {
  // Its settings, read by itself (docs/get-started/backend.md): backend/config.yaml, which unobase backend-config writes
  // from unobase/unobase.yaml, one environment's (nx serve writes the local one first). Never unobase.yaml itself.
  defaults: {
    // This backend's own endpoints, described in its spec (docs/database/openapi.md, "Custom endpoints").
    'openapi.file': resolve(import.meta.dirname, '../openapi.yaml'),
  },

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
          const [project] = await job.db((sql) => sql<Pick<ProjectRow, 'name'>[]>`
            SELECT name FROM protected.projects WHERE id = ${id} AND owner_id = ub_auth.user_id()`);
          if (project) console.log(`Demo: project "${project.name}" created`);
        },
      },
    }),
    email(),
    openapi(),
    admin(),
  ],
  // This backend's own routes visitors may call; any other needs a login.
  publicRoutes: ['/rpc/hello'],
});

app.onError(unobaseErrorHandler(unobase));
app.notFound((c) => c.json({ error: 'not_found', message: 'Not found' }, 404));

// An RPC function moved to code (docs/contributing/architecture.md, "Where the logic lives"): it
// replaces the SQL function public.hello, with the same request and response (../openapi.yaml). Visitors
// may call it (publicRoutes, above), as the function's @public said.
app.post('/rpc/hello', async (c) => {
  // Checked against ../openapi.yaml before it gets here. Every argument has a default: the body may be empty.
  const { name = 'world' } = JSON.parse((await c.req.text()).trim() || '{}') as { name?: string };
  c.header('X-Demo-Implementation', 'node');
  return c.json(`Hello, ${name}!`);
});

// Requires a logged-in user, and runs as that user: their own projects only.
app.get('/custom/project-stats', async (c) => {
  const [row] = await c.var.unobase.db.transaction(
    (sql) => sql`SELECT count(*) AS count FROM protected.projects WHERE owner_id = ub_auth.user_id()`,
  );
  return c.json({ projectCount: Number(row!.count) });
});

// A path parameter. Another user's project: the same 404 as a project that doesn't exist.
app.get('/custom/projects/:id', async (c) => {
  const [project] = await c.var.unobase.db.transaction(
    (sql) => sql<Pick<ProjectRow, 'id' | 'name'>[]>`
      SELECT id, name FROM protected.projects
      WHERE id::text = ${c.req.param('id')} AND owner_id = ub_auth.user_id()`,
  );
  if (!project) throw ApiError.notFound('No such project');
  return c.json({ id: project.id, name: project.name });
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
