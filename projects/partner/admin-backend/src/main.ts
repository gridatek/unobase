/**
 * The partner's admin backend (docs/features/admin.md, option 3): a backend of the project's own, with the auth and
 * admin features on the partner's database, apart from its backend (../../backend, the app's API only). It serves the
 * admin frontend at /admin/. Its address is unobase.yaml's admin-backend (url, port); its settings, the project's.
 * Run: npx nx dev partner-admin-backend (unobase up, then this backend in dev mode)
 */
import { createServer } from 'node:http';
import { admin } from '@unobase/admin';
import { auth } from '@unobase/auth';
import { mountUnobase, unobaseErrorHandler, unobaseNotFoundHandler } from '@unobase/express';
import express from 'express';

const app = express();
const unobase = await mountUnobase(app, {
  // Its settings, read by itself: admin-backend/config.yaml, which unobase backend-config --admin writes there
  // (admin-backend.config-dir), one environment's (nx serve writes the local one first). Never unobase.yaml itself.
  features: [auth(), admin()],
  // Its redirect to the page, open to all as the page is.
  publicRoutes: ['/'],
});
// Its own address: the page is the admin's, at /admin/.
app.get('/', (_req, res) => {
  res.redirect('/admin/');
});

// Last: unknown paths and the project's errors as the framework's JSON.
app.use(unobaseNotFoundHandler());
app.use(unobaseErrorHandler(unobase));

const server = createServer(app);
await unobase.start(server);
server.listen(unobase.config.port, () => {
  unobase.log('listening on port ' + unobase.config.port);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    // The requests in progress are answered, then the database closes.
    server.close(() => void unobase.close());
    void unobase.stop();
  });
}
