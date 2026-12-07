/**
 * The demo backend on Node: Hono with every Unobase piece (auth, rpc, storage, realtime, jobs, email, openapi,
 * admin) through @unobase/hono, plus the project's own routes. See docs/backend.md.
 *
 * Run: nx run demo-backend:serve (after unobase up)
 */
import { resolve } from 'node:path';

import { ApiError, createBackend } from '@unobase/core';
import { requireUser, serve, unobase } from '@unobase/hono';
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import { storage } from '@unobase/storage';
import { realtime } from '@unobase/realtime';
import { jobs } from '@unobase/jobs';
import { email } from '@unobase/email';
import { openapi } from '@unobase/openapi';
import { admin } from '@unobase/admin';
import { Hono } from 'hono';

const backend = await createBackend({
  // Local defaults, matching ../infra/.env.example. Environment variables win.
  defaults: {
    UB_BACKEND_PORT: '10101',
    UB_DB_HOST: 'localhost',
    UB_DB_PORT: '10102',
    UB_DB_NAME: 'demo',
    UB_DB_APP_USER: 'demo_app',
    UB_DB_APP_PASSWORD: 'demo_app_local',
    UB_ENV: 'local',
    UB_DB_LOCATION: resolve(import.meta.dirname, '../../db'),
    // This backend's own endpoints, described in its spec (docs/openapi.md, "Custom endpoints").
    UB_OPENAPI_FILE: resolve(import.meta.dirname, '../openapi.yaml'),
    // The frontend, for the links in emails (docs/authentication.md).
    UB_APP_URL: 'http://localhost:10100',
    // Signs the session cookie (docs/better-auth.md): local only, like ../infra/.env.example.
    UB_AUTH_SECRET: 'demo_local_auth_secret_not_for_production',
    // Login with a code by email (docs/passwordless.md), read in Mailpit.
    UB_AUTH_EMAIL_LOGIN: 'true',
    // Passkeys (docs/passwordless.md): localhost needs no HTTPS for them.
    UB_AUTH_PASSKEYS: 'true',
    // Two-factor authentication (docs/two-factor.md): codes from an authenticator app.
    UB_AUTH_TWO_FACTOR: 'true',
    // Mailpit from Docker Compose (docs/email.md).
    UB_SMTP_HOST: 'localhost',
    UB_SMTP_PORT: '10106',
    UB_SMTP_SECURITY: 'none',
    UB_EMAIL_FROM: 'Unobase Demo <no-reply@demo.localhost>',
  },

  pieces: [auth(), rpc(), storage(), realtime(), jobs(), email(), openapi(), admin()],
});
const { db } = backend;

// The framework's routes (/auth, /rpc…) answer through unobase(backend), first; then this backend's own, described in
// ../openapi.yaml (docs/openapi.md, "Custom endpoints").
const app = new Hono();
app.use(unobase(backend));

// An RPC function moved to code (docs/architecture.md, "Where the logic lives"): it
// replaces the SQL function public.hello, with the same request and response (../openapi.yaml). Open like every
// /rpc function: the route decides who may call it.
app.post('/rpc/hello', async (c) => {
  const text = await c.req.text();
  let args: unknown = null;
  try {
    args = text.trim() === '' ? {} : JSON.parse(text);
  } catch {
    // invalid JSON: refused below
  }
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    throw ApiError.badRequest('invalid_body', 'The request body must be a JSON object of named arguments');
  }
  const unknown = Object.keys(args).filter((key) => key !== 'name');
  if (unknown.length > 0) throw ApiError.badRequest('unknown_argument', `Unknown argument(s): ${unknown.join(', ')}`);
  const { name = 'world' } = args as { name?: unknown };
  if (typeof name !== 'string') throw ApiError.badRequest('invalid_input', 'name must be a string');
  c.header('X-Demo-Implementation', 'node');
  return c.json(`Hello, ${name}!`);
});

// A code handler (docs/jobs.md): enqueued when a project is created
// (db/functions/R__1_080_project_jobs.sql), run as its owner, so RLS applies. A real project would send an email.
// The worker is there: the jobs piece is in the list.
backend.jobs!.handle('announce_project', async (job) => {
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

await serve(app, backend);
