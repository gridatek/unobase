/**
 * The partner backend on Node: Hono with every Unobase piece (auth, rpc, storage, realtime, jobs, email, openapi,
 * admin), plus the project's own routes (docs/backend.md). Run: npx unobase dev
 */
import { resolve } from 'node:path';

import { start } from '@unobase/core';
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import { storage } from '@unobase/storage';
import { realtime } from '@unobase/realtime';
import { jobs } from '@unobase/jobs';
import { email } from '@unobase/email';
import { openapi } from '@unobase/openapi';
import { admin } from '@unobase/admin';

await start({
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
    UB_API_LOCATION: resolve(import.meta.dirname, '../../api'),
    // Your frontend, for the links in emails (docs/authentication.md).
    UB_APP_URL: 'http://localhost:10500',
    // Signs the session cookie (docs/better-auth.md): local only, like ../.env.example.
    UB_AUTH_SECRET: 'partner_local_auth_secret_not_for_production',
    // Mailpit from Docker Compose (docs/email.md).
    UB_SMTP_HOST: 'localhost',
    UB_SMTP_PORT: '10506',
    UB_SMTP_SECURITY: 'none',
    UB_EMAIL_FROM: 'Partner <no-reply@partner.localhost>',
  },

  pieces: [auth(), rpc(), storage(), realtime(), jobs(), email(), openapi(), admin()],

  // The project's own routes, described in ../../api/openapi.yaml (docs/openapi.md, "Custom endpoints"), e.g.
  //   app.get('/custom/hello', (c) => c.json({ hello: requireUser(c).email }));
  configure: () => {},
});
