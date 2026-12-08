/**
 * The partner backend: Express, with the Unobase pieces it uses, plus the project's own routes
 * (docs/backend.md). Pieces: auth, rpc, storage, realtime, jobs, email, openapi, admin. Each is an npm package, @unobase/<piece>: add or remove one
 * here and in package.json. Generated once by `unobase new backend`: this file is yours. Run: npx unobase dev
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
  // Its settings come from the environment: on this machine, the project's unobase/.env, which unobase dev and nx serve
  // pass to it; deployed, the server's (docs/configuration.md). Only where its own files are is set here.
  defaults: {
    UB_DB_LOCATION: resolve(import.meta.dirname, '../../unobase/db'),
    // This backend's own endpoints, described in its spec (docs/openapi.md, "Custom endpoints").
    UB_OPENAPI_FILE: resolve(import.meta.dirname, '../openapi.yaml'),
  },

  pieces: [auth(), rpc(), storage(), realtime(), jobs(), email(), openapi(), admin()],
});

// The framework's routes (/auth, /rpc…) answer through unobase(backend), first; then this backend's own, described in
// ../openapi.yaml (docs/openapi.md, "Custom endpoints"). E.g., with requireUser from @unobase/express:
//   app.get('/custom/hello', (req, res) => { res.json({ hello: requireUser(req).email }); });
const app = express();
app.use(unobase(backend));
// After it: the framework's routes read their own bodies.
app.use(express.json());

// Job handlers (docs/jobs.md): backend.jobs!.handle('kind', async (job) => { … });

await serve(app, backend);
