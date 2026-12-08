#!/usr/bin/env node
/**
 * The admin backend (docs/admin.md): the auth and admin pieces on a project's database, apart from the project's
 * backend, in Hono; it serves the admin frontend at /admin/ (the admin piece's). The framework's app, the same for every
 * project: run it, don't copy it. A normal backend of the framework, in any mode: the admin API for
 * the project's users with the admin role, and in dev mode for this machine without logging in.
 *
 *   npx unobase admin                         # in a project: dev mode, on its database
 *   npx unobase admin -C projects/shop        # in this repository: a project's
 *   npx nx serve admin-backend                # in this repository: the demo's
 *
 * Like a project's backend, it reads the project's unobase.yaml (docs/configuration.md), named by UB_CONFIG_FILE:
 * unobase admin gives it the project's, nx serve the demo's; or only its environment variables. Its port:
 * services.admin in its local environment (10108 for the demo), or UB_SERVICES_ADMIN.
 */
import { admin } from '@unobase/admin';
import { auth } from '@unobase/auth';
import { createBackend } from '@unobase/core';
import { fileSettings } from '@unobase/core/settings';
import { serve, unobase } from '@unobase/hono';
import { Hono } from 'hono';

// Its port: services.admin in the project's local environment (unobase-local.yaml: 10108 for the demo), or
// UB_SERVICES_ADMIN; else the backend's own (server.port).
const file = process.env['UB_CONFIG_FILE'];
const settings = file ? fileSettings(file, process.env) : {};
const port = process.env['UB_SERVICES_ADMIN'] || settings['UB_SERVICES_ADMIN'];

const backend = await createBackend({
  // Its port is the admin backend's, not the project backend's.
  env: { ...process.env, ...(port ? { UB_SERVER_PORT: port } : {}) },
  pieces: [auth(), admin()],
});

const app = new Hono();
// Its own port: the page is the admin's, at /admin/ as in a project's backend with the admin piece.
app.get('/', (c) => c.redirect('/admin/'));
app.use(unobase(backend));

await serve(app, backend);
