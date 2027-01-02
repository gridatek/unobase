/**
 * The meta dashboard's backend: Hono with the Unobase features it uses (docs/get-started/backend.md): the login on the
 * company's login server, and the list, a SQL function.
 *
 * Run: npx nx dev meta-dashboard-backend (unobase up, then this backend in dev mode)
 */
import { createServer } from 'node:http';

import { getRequestListener } from '@hono/node-server';
import { auth } from '@unobase/auth';
import { mountUnobase, unobaseErrorHandler, unobaseNotFoundHandler } from '@unobase/hono';
import { openapi } from '@unobase/openapi';
import { rpc } from '@unobase/rpc';
import { Hono } from 'hono';

const app = new Hono();
const ub = await mountUnobase(app, { features: [auth(), rpc(), openapi()] });
app.onError(unobaseErrorHandler(ub));
app.notFound(unobaseNotFoundHandler());

const server = createServer(getRequestListener(app.fetch));
await ub.start(server);
server.listen(ub.config.port, () => ub.log(`listening on port ${ub.config.port}`));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    // The requests in progress are answered, then the database closes.
    server.close(() => void ub.close());
    void ub.stop();
  });
}
