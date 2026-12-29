/**
 * The helpdesk backend: Fastify, with the Unobase features it uses, plus the project's own routes
 * (docs/get-started/backend.md). Features: auth, rpc, storage, realtime, jobs, email, openapi, admin. Each is an npm package, @unobase/<feature>: add or remove one
 * here and in package.json. Run: npx nx dev helpdesk-backend (unobase up, then this backend in dev mode)
 */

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

import { channels } from './channels.ts';

const app = Fastify();
await app.register(unobasePlugin, {
  // Its settings, read by itself (docs/get-started/backend.md): backend/config.yaml, which unobase backend-config writes
  // from unobase/unobase.yaml, one environment's (nx serve writes the local one first). Never unobase.yaml itself.
  features: [
    auth(), rpc(),
    storage({
      buckets: {
        attachments: { share: true, temporary: true, allowedTypes: ['image/jpeg', 'image/png', 'application/pdf'] },
      },
    }),
    realtime(channels), jobs(), email(), openapi(), admin(),
  ],
});
// Unknown paths and the project's errors as the framework's JSON.
app.setErrorHandler(unobaseErrorHandler(app.ub));
app.setNotFoundHandler(unobaseNotFoundHandler());

await app.listen({ port: app.ub.config.port, host: '0.0.0.0' });
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void app.close());
