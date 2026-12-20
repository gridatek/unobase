/**
 * The partner backend: Express, with the Unobase features it uses, plus the project's own routes
 * (docs/get-started/backend.md). Features: auth, rpc, storage, realtime, jobs, email, openapi. Each is an npm package, @unobase/<feature>: add or remove one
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
import express from 'express';

const backend = await createBackend({
  // Its settings, read by itself (docs/get-started/backend.md): backend/config.yaml, which unobase backend-config writes
  // from unobase/unobase.yaml, one environment's (nx serve writes the local one first). Never unobase.yaml itself.
  defaults: {
    // This backend's own endpoints, described in its spec (docs/database/openapi.md, "Custom endpoints").
    'openapi.file': resolve(import.meta.dirname, '../openapi.yaml'),
  },

  features: [auth(), rpc(), storage(), realtime(), jobs(), email(), openapi()],
});

// The framework's routes (/auth, /rpc…) answer through unobase(backend), first; then this backend's own, described in
// ../openapi.yaml (docs/database/openapi.md, "Custom endpoints"). E.g., with requireUser from @unobase/express:
//   app.get('/custom/hello', (req, res) => { res.json({ hello: requireUser(req).email }); });
const app = express();
app.use(unobase(backend));
// After it: the framework's routes read their own bodies.
app.use(express.json({ limit: backend.config.maxBodySizeKb * 1024 }));

// Job handlers (docs/features/jobs.md), given to the feature above: jobs({ handlers: { kind: async (job) => { … } } }).

await serve(app, backend);
