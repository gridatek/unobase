/**
 * The helpdesk backend: Fastify, with the Unobase features it uses, plus the project's own routes
 * (docs/get-started/backend.md). Features: auth, rpc, storage, realtime, jobs, email, openapi, admin. Each is an npm package, @unobase/<feature>: add or remove one
 * here and in package.json. Run: npx nx dev helpdesk-backend (unobase up, then this backend in dev mode)
 */
import { resolve } from 'node:path';

import { createBackend } from '@unobase/core';
import { serve, unobase } from '@unobase/fastify';
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import { storage } from '@unobase/storage';
import { realtime } from '@unobase/realtime';
import { jobs } from '@unobase/jobs';
import { email } from '@unobase/email';
import { openapi } from '@unobase/openapi';
import { admin } from '@unobase/admin';
import Fastify from 'fastify';

const backend = await createBackend({
  // Its settings, read by itself (docs/get-started/backend.md): backend/config.yaml, which unobase backend-config writes
  // from unobase/unobase.yaml, one environment's (nx serve writes the local one first). Never unobase.yaml itself.
  defaults: {
    // This backend's own endpoints, described in its spec (docs/database/openapi.md, "Custom endpoints").
    'openapi.file': resolve(import.meta.dirname, '../openapi.yaml'),
  },

  features: [auth(), rpc(), storage(), realtime(), jobs(), email(), openapi(), admin()],
});

// The framework's routes (/auth, /rpc…) answer through unobase(backend), first; then this backend's own, described in
// ../openapi.yaml (docs/database/openapi.md, "Custom endpoints"). E.g., with requireUser from @unobase/fastify:
//   app.get('/custom/hello', async (request) => ({ hello: requireUser(request).email }));
const app = Fastify();
await app.register(unobase(backend));

// Job handlers (docs/features/jobs.md), given to the feature above: jobs({ handlers: { kind: async (job) => { … } } }).

await serve(app, backend);
