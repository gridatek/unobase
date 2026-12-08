#!/usr/bin/env node
/**
 * The admin backend (docs/admin.md): the auth and admin pieces on a project's database, apart from the project's
 * backend, in Hono; it serves the admin frontend at /admin/ (the admin piece's). The framework's app, the same for every
 * project: run it, don't copy it. A normal backend of the framework: any mode, its image (Dockerfile); the admin API for
 * the project's users with the admin role, and in dev mode for this machine without logging in.
 *
 *   npx unobase admin                         # in a project: dev mode, on its database
 *   npx unobase admin -C projects/shop        # in this repository: a project's
 *   npx nx serve admin-backend                # in this repository: the demo's
 *
 * Like a project's backend, it reads only its environment (docs/configuration.md): unobase admin gives it the project's
 * settings and unobase/db/ folder (UB_DB_LOCATION), nx serve the demo's (Node reads projects/demo/unobase/.env); deployed, the
 * server's. Its port: UB_ADMIN_BACKEND_PORT, else the one of the project's block ending in 08 (10108 for the demo).
 */
import { admin } from '@unobase/admin';
import { auth } from '@unobase/auth';
import { createBackend } from '@unobase/core';
import { serve, unobase } from '@unobase/hono';
import { Hono } from 'hono';

// The project's block starts 2 below its database port (10100, 10102): the admin backend's port ends in 08.
const dbPort = process.env['UB_DB_PORT'];
const port = process.env['UB_ADMIN_BACKEND_PORT'] || (dbPort ? String(Number(dbPort) + 6) : undefined);

const backend = await createBackend({
  // Its port is the admin backend's, not the project backend's.
  env: { ...process.env, ...(port ? { UB_BACKEND_PORT: port } : {}) },
  pieces: [auth(), admin()],
});

const app = new Hono();
// Its own port: the page is the admin's, at /admin/ as in a project's backend with the admin piece.
app.get('/', (c) => c.redirect('/admin/'));
app.use(unobase(backend));

await serve(app, backend);
