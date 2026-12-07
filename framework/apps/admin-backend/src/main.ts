#!/usr/bin/env node
/**
 * The admin backend (docs/admin.md): the auth and admin pieces on a project's database, apart from the project's
 * backend, in Hono; it serves the admin frontend at /admin/ (the admin piece's). The framework's app, the same for every
 * project: run it, don't copy it. A normal backend of the framework: any mode, its image (Dockerfile); the admin API for
 * the project's users with the admin role, and in dev mode for this machine without logging in.
 *
 *   npx unobase admin                                            # in a project: dev mode, on its database
 *   npx nx serve admin-backend                                   # in this repository: the demo's
 *   UB_ADMIN_PROJECT=projects/shop npx nx serve admin-backend    # another project's
 *
 * The project: UB_ADMIN_PROJECT, else the demo in this repository, else the current folder. Its settings: the
 * environment's, then the project's (its infra/.env, else infra/.env.example) when it has the project's folder. Its
 * port: UB_ADMIN_BACKEND_PORT, else the one of the project's block ending in 08 (10108 for the demo).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';

import { admin } from '@unobase/admin';
import { auth } from '@unobase/auth';
import { createBackend } from '@unobase/core';
import { serve, unobase } from '@unobase/hono';
import { Hono } from 'hono';

// In this repository (framework/apps/admin-backend/src): projects are relative to its root. Published: to the folder
// it runs in.
const REPOSITORY = resolve(import.meta.dirname, '../../../..');
const inRepository = existsSync(join(REPOSITORY, 'framework', 'packages', 'core', 'package.json'));
const asked = process.env['UB_ADMIN_PROJECT'];
const project = inRepository ? resolve(REPOSITORY, asked ?? 'projects/demo') : resolve(asked ?? '.');

/**
 * The project's settings: its infra/.env, else its infra/.env.example (unobase.json's `infra` names another folder);
 * none without its folder (an image, a server).
 */
function projectSettings(dir: string): Record<string, string> {
  const settingsFile = join(dir, 'unobase.json');
  const infra = existsSync(settingsFile)
    ? ((JSON.parse(readFileSync(settingsFile, 'utf8')) as { infra?: string }).infra ?? 'infra')
    : 'infra';
  const file = [join(dir, infra, '.env'), join(dir, infra, '.env.example')].find((f) => existsSync(f));
  if (!file) {
    if (asked)
      throw new Error(`No ${infra}/.env or .env.example in ${dir}: set UB_ADMIN_PROJECT to a project's folder`);
    return {};
  }
  return Object.fromEntries(
    Object.entries(parseEnv(readFileSync(file, 'utf8'))).filter(([, v]) => v !== undefined && v !== ''),
  ) as Record<string, string>;
}

const settings = projectSettings(project);
// The project's block starts 2 below its database port (10100, 10102): the admin backend's port ends in 08.
const dbPort = settings['UB_DB_PORT'] ?? process.env['UB_DB_PORT'];
const port = process.env['UB_ADMIN_BACKEND_PORT'] ?? (dbPort ? String(Number(dbPort) + 6) : undefined);

const backend = await createBackend({
  // The environment wins; the port is the admin backend's, not the project backend's.
  env: { ...process.env, ...(port ? { UB_BACKEND_PORT: port } : {}) },
  defaults: { ...settings, UB_DB_LOCATION: join(project, 'db') },
  pieces: [auth(), admin()],
});

const app = new Hono();
// Its own port: the page is the admin's, at /admin/ as in a project's backend with the admin piece.
app.get('/', (c) => c.redirect('/admin/'));
app.use(unobase(backend));

await serve(app, backend);
