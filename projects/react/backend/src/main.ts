/**
 * The React demo's backend: Hono with the Unobase features it uses (docs/get-started/backend.md). Its login is Better
 * Auth's, at /api/auth: the frontend uses Better Auth's own client and ready-made screens.
 *
 * Run: npx nx dev react-backend (unobase up, then this backend in dev mode)
 */
import { createServer } from 'node:http';

import { getRequestListener } from '@hono/node-server';
import { admin } from '@unobase/admin';
import { auth } from '@unobase/auth';
import { email } from '@unobase/email';
import { mountUnobase, unobaseErrorHandler, unobaseNotFoundHandler } from '@unobase/hono';
import { jobs } from '@unobase/jobs';
import { rpc } from '@unobase/rpc';
import { Hono } from 'hono';

const app = new Hono();
// admin: Better Auth's admin endpoints. Its page isn't served: the frontend has Better Auth UI's.
const unobase = await mountUnobase(app, { features: [auth(), rpc(), jobs(), email(), admin({ page: false })] });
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
