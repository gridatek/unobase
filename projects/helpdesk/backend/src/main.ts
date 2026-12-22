/**
 * The helpdesk backend: Fastify, with the Unobase features it uses, plus the project's own routes
 * (docs/get-started/backend.md). Features: auth, rpc, storage, realtime, jobs, email, openapi, admin. Each is an npm package, @unobase/<feature>: add or remove one
 * here and in package.json. Run: npx nx dev helpdesk-backend (unobase up, then this backend in dev mode)
 */
import { resolve } from 'node:path';

import { unobaseErrorHandler, unobaseNotFoundHandler, unobasePlugin } from '@unobase/fastify';
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import { storage } from '@unobase/storage';
import { realtime } from '@unobase/realtime';
import { jobs } from '@unobase/jobs';
import { email } from '@unobase/email';
import { openapi } from '@unobase/openapi';
import { admin } from '@unobase/admin';
import Fastify from 'fastify';

const app = Fastify();
await app.register(unobasePlugin, {
  // Its settings, read by itself (docs/get-started/backend.md): backend/config.yaml, which unobase backend-config writes
  // from unobase/unobase.yaml, one environment's (nx serve writes the local one first). Never unobase.yaml itself.
  defaults: {
    // This backend's own endpoints, described in its spec (docs/database/openapi.md, "Custom endpoints").
    'openapi.file': resolve(import.meta.dirname, '../openapi.yaml'),
  },

  features: [auth(), rpc(), storage(), realtime(), jobs(), email(), openapi(), admin()],
});
// Unknown paths and the project's errors as the framework's JSON.
app.setErrorHandler(unobaseErrorHandler(app.unobase));
app.setNotFoundHandler(unobaseNotFoundHandler());

await app.listen({ port: app.unobase.config.port, host: '0.0.0.0' });
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void app.close());
