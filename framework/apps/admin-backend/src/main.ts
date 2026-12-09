#!/usr/bin/env node
/**
 * The admin backend (docs/features/admin.md): the auth and admin pieces on a project's database, apart from the project's
 * backend, in Hono; it serves the admin frontend at /admin/ (the admin piece's). The framework's app, the same for every
 * project: run it, don't copy it. A normal backend of the framework, in any mode: the admin API for
 * the project's users with the admin role, and in dev mode for this machine without logging in.
 *
 *   npx unobase admin                         # in a project's unobase/: dev mode, on its database
 *   cd projects/shop/unobase && npx unobase admin   # in this repository: a project's
 *   npx nx serve admin-backend                # in this repository: the demo's
 *
 * Like a project's backend, it reads the project's unobase.yaml (docs/get-started/configuration.md), named as its argument:
 * unobase admin gives it the project's, nx serve the demo's. Its port: services.admin in its local environment (10108
 * for the demo).
 */
import { admin } from '@unobase/admin';
import { auth } from '@unobase/auth';
import { createBackend } from '@unobase/core';
import { fileSettings } from '@unobase/core/settings';
import { serve, unobase } from '@unobase/hono';
import { Hono } from 'hono';

const file = process.argv[2];
if (!file) {
  console.error("Usage: unobase-admin-backend <the project's unobase.yaml>");
  process.exit(2);
}
// Its port: services.admin in the project's local environment (unobase-local.yaml: 10108 for the demo); else the
// backend's own (server.port).
const port = fileSettings(file, process.env)['UB_SERVICES_ADMIN'];

const backend = await createBackend({
  config: file,
  // Its port is the admin backend's, not the project backend's.
  ...(port ? { settings: { UB_SERVER_PORT: port } } : {}),
  pieces: [auth(), admin()],
});

const app = new Hono();
// Its own port: the page is the admin's, at /admin/ as in a project's backend with the admin piece.
app.get('/', (c) => c.redirect('/admin/'));
app.use(unobase(backend));

await serve(app, backend);
