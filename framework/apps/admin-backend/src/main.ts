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
 * UB_ADMIN_BACKEND_PORT, else the one of the project's block ending in 08 (10108 for the demo).
 */
import { admin } from '@unobase/admin';
import { auth } from '@unobase/auth';
import { createBackend } from '@unobase/core';
import { readProjectFile } from '@unobase/core/settings';
import { serve, unobase } from '@unobase/hono';
import { Hono } from 'hono';

// The project's block (10100 for the demo): the admin backend's port ends in 08. Without the file, from the database's
// port, 2 into the block.
const file = process.env['UB_CONFIG_FILE'];
const dbPort = process.env['UB_DB_PORT'];
const block = file ? readProjectFile(file).ports : dbPort ? Number(dbPort) - 2 : undefined;
const port = process.env['UB_ADMIN_BACKEND_PORT'] || (block ? String(block + 8) : undefined);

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
