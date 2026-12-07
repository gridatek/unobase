// The dev server serves the page at http://localhost:10090/admin/ and forwards /admin/api and /auth to the admin
// backend (docs/admin.md): framework/apps/admin-backend, which `nx serve admin-frontend` starts too, on the port of the
// project's block ending in 08 (the demo's, or UB_ADMIN_PROJECT's, e.g.
// UB_ADMIN_PROJECT=projects/shop npx nx serve admin-frontend). Or a project's backend with the admin piece:
// UB_ADMIN_BACKEND_URL=http://localhost:10101. In dev mode, from this machine, no login is needed.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';

function adminBackendUrl() {
  if (process.env.UB_ADMIN_BACKEND_URL) return process.env.UB_ADMIN_BACKEND_URL;
  if (process.env.UB_ADMIN_BACKEND_PORT) return `http://localhost:${process.env.UB_ADMIN_BACKEND_PORT}`;
  const project = resolve(import.meta.dirname, '../../..', process.env.UB_ADMIN_PROJECT ?? 'projects/demo');
  // The project's settings: its infra/.env, else infra/.env.example.
  const file = [join(project, 'infra', '.env'), join(project, 'infra', '.env.example')].find((f) => existsSync(f));
  const dbPort = Number(file ? parseEnv(readFileSync(file, 'utf8')).UB_DB_PORT : 10102);
  return `http://localhost:${dbPort + 6}`;
}

const target = adminBackendUrl();

// /auth too: the login, on the same origin, so that the session cookie goes with the admin API's calls.
export default {
  '/admin/api': { target, secure: false },
  '/auth': { target, secure: false },
};
