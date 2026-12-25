/**
 * The Angular demo's backend: Hono with the Unobase features it uses (docs/get-started/backend.md). The admin feature
 * serves the endpoints the app's own admin pages call.
 *
 * Run: npx nx dev angular-backend (unobase up, then this backend in dev mode)
 */
import { createServer } from 'node:http';

import { getRequestListener } from '@hono/node-server';
import { admin } from '@unobase/admin';
import { auth } from '@unobase/auth';
import { email } from '@unobase/email';
import { mountUnobase, unobaseErrorHandler, unobaseNotFoundHandler } from '@unobase/hono';
import { jobs } from '@unobase/jobs';
import { openapi } from '@unobase/openapi';
import { rpc } from '@unobase/rpc';
import { storage } from '@unobase/storage';
import { Hono } from 'hono';

const app = new Hono();
const unobase = await mountUnobase(app, {
  features: [auth(), rpc(), storage(), jobs(), email(), openapi(), admin({ page: false })],
});
app.onError(unobaseErrorHandler(unobase));
app.notFound(unobaseNotFoundHandler());

const server = createServer(getRequestListener(app.fetch));
await unobase.start(server);
server.listen(unobase.config.port, () => unobase.log(`listening on port ${unobase.config.port}`));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    // The requests in progress are answered, then the database closes.
    server.close(() => void unobase.close());
    void unobase.stop();
  });
}
