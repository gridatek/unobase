/**
 * The partner backend: Express, with the Unobase pieces it uses, plus the project's own routes
 * (docs/get-started/backend.md). Pieces: auth, rpc, storage, realtime, jobs, email, openapi, admin. Each is an npm package, @unobase/<piece>: add or remove one
 * here and in package.json. Run: npx nx dev partner-backend (unobase up, then this backend in dev mode)
 */
import { resolve } from 'node:path';

import { createBackend } from '@unobase/core';
import { serve, unobase } from '@unobase/express';
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import { storage } from '@unobase/storage';
import { realtime } from '@unobase/realtime';
import { jobs } from '@unobase/jobs';
import { email } from '@unobase/email';
import { openapi } from '@unobase/openapi';
import { admin } from '@unobase/admin';
import express from 'express';

const backend = await createBackend({
  // Its settings (docs/get-started/backend.md): the config.yaml unobase backend-config writes from unobase/unobase.yaml,
  // one environment's (nx serve writes the local one first); ${…} from the environment. Never unobase.yaml itself.
  config: resolve(import.meta.dirname, '../config.yaml'),
  defaults: {
    // This backend's own endpoints, described in its spec (docs/database/openapi.md, "Custom endpoints").
    UB_OPENAPI_FILE: resolve(import.meta.dirname, '../openapi.yaml'),
  },

  pieces: [auth(), rpc(), storage(), realtime(), jobs(), email(), openapi(), admin()],
});

// The framework's routes (/auth, /rpc…) answer through unobase(backend), first; then this backend's own, described in
// ../openapi.yaml (docs/database/openapi.md, "Custom endpoints"). E.g., with requireUser from @unobase/express:
//   app.get('/custom/hello', (req, res) => { res.json({ hello: requireUser(req).email }); });
const app = express();
app.use(unobase(backend));
// After it: the framework's routes read their own bodies.
app.use(express.json());

// Job handlers (docs/features/jobs.md): backend.jobs!.handle('kind', async (job) => { … });

await serve(app, backend);
