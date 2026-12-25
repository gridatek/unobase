/**
 * The partner backend: Express, with the Unobase features it uses, plus the project's own routes
 * (docs/get-started/backend.md). Features: auth, rpc, storage, realtime, jobs, email, openapi, admin. Each is an npm package, @unobase/<feature>: add or remove one
 * here and in package.json. Run: npx nx dev partner-backend (unobase up, then this backend in dev mode)
 */
import { createServer } from 'node:http';
import { resolve } from 'node:path';

import { mountUnobase, unobaseErrorHandler, unobaseNotFoundHandler } from '@unobase/express';
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import { storage } from '@unobase/storage';
import { realtime } from '@unobase/realtime';
import { jobs } from '@unobase/jobs';
import { email } from '@unobase/email';
import { openapi } from '@unobase/openapi';
import { admin } from '@unobase/admin';
import express from 'express';

const app = express();
const unobase = await mountUnobase(app, {
  // Its settings, read by itself (docs/get-started/backend.md): backend/config.yaml, which unobase backend-config writes
  // from unobase/unobase.yaml, one environment's (nx serve writes the local one first). Never unobase.yaml itself.
  defaults: {
    // This backend's own endpoints, described in its spec (docs/database/openapi.md, "Custom endpoints").
    'openapi.file': resolve(import.meta.dirname, '../openapi.yaml'),
  },

  features: [auth(), rpc(), storage(), realtime(), jobs(), email(), openapi(), admin()],
});

// After it: the framework's routes read their own bodies.
app.use(express.json({ limit: unobase.config.maxBodySizeKb * 1024 }));

// Last: unknown paths and the project's errors as the framework's JSON.
app.use(unobaseNotFoundHandler());
app.use(unobaseErrorHandler(unobase));

const server = createServer(app);
await unobase.start(server);
server.listen(unobase.config.port);
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    // The requests in progress are answered, then the database closes.
    server.close(() => void unobase.close());
    void unobase.stop();
  });
}
