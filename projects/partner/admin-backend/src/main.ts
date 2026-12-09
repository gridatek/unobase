/**
 * The partner's admin backend (docs/features/admin.md, option 3): a backend of the project's own, with the auth and
 * admin pieces on the partner's database, apart from its backend (../../backend, the app's API only). It serves the
 * admin frontend at /admin/. Its address is unobase.yaml's admin-backend (url, port); its settings, the project's.
 * Run: npx nx dev partner-admin-backend (unobase up, then this backend in dev mode)
 */
import { resolve } from 'node:path';

import { admin } from '@unobase/admin';
import { auth } from '@unobase/auth';
import { createBackend } from '@unobase/core';
import { serve, unobase } from '@unobase/express';
import express from 'express';

const backend = await createBackend({
  // Its settings: the config.yaml unobase backend-config --admin writes from unobase/unobase.yaml (admin-backend.config-dir),
  // one environment's (nx serve writes the local one first); ${…} from the environment. Never unobase.yaml itself.
  config: resolve(import.meta.dirname, '../config.yaml'),
  pieces: [auth(), admin()],
});

const app = express();
// Its own address: the page is the admin's, at /admin/.
app.get('/', (_req, res) => {
  res.redirect('/admin/');
});
app.use(unobase(backend));

await serve(app, backend);
