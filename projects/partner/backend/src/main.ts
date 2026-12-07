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
  // Local defaults (.env has the same values). Environment variables win.
  defaults: {
    UB_BACKEND_PORT: '10501',
    UB_DB_HOST: 'localhost',
    UB_DB_PORT: '10502',
    UB_DB_NAME: 'partner',
    UB_DB_APP_USER: 'partner_app',
    UB_DB_APP_PASSWORD: 'partner_app_local',
    UB_ENV: 'local',
    UB_DB_LOCATION: resolve(import.meta.dirname, '../../db'),
    // This backend's own endpoints, described in its spec (docs/openapi.md, "Custom endpoints").
    UB_OPENAPI_FILE: resolve(import.meta.dirname, '../openapi.yaml'),
    // Your frontend, for the links in emails (docs/authentication.md).
    UB_APP_URL: 'http://localhost:10500',
    // Signs the session cookie (docs/better-auth.md): local only, like ../infra/.env.example.
    UB_AUTH_SECRET: 'partner_local_auth_secret_not_for_production',
    // Mailpit from Docker Compose (docs/email.md).
    UB_SMTP_HOST: 'localhost',
    UB_SMTP_PORT: '10506',
    UB_SMTP_SECURITY: 'none',
    UB_EMAIL_FROM: 'Partner <no-reply@partner.localhost>',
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
