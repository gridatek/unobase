#!/usr/bin/env node
/**
 * The admin backend (docs/features/admin.md): the auth and admin features on a project's database, apart from the project's
 * backend, in Hono; it serves the admin frontend at /admin/ (the admin feature's). The framework's app, the same for every
 * project: run it, don't copy it. A normal backend of the framework, in any mode: the admin API for
 * the project's users with the admin role, and in dev mode for this machine without logging in.
 *
 *   npx unobase admin                         # in a project's unobase/: dev mode, on its database
 *   cd projects/shop/unobase && npx unobase admin   # in this repository: a project's
 *   npx nx serve admin-backend                # in this repository: the demo's
 *
 * Like a project's backend, it reads a config.yaml, named as its argument, never unobase.yaml: unobase admin writes it
 * one from the project's local environment (in data/admin/ of its Unobase folder), at its admin-backend address
 * (http://localhost:10108 for the demo).
 */
import { createServer } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import { admin } from '@unobase/admin';
import { auth } from '@unobase/auth';
import { mountUnobase, unobaseErrorHandler, unobaseNotFoundHandler } from '@unobase/hono';
import { Hono } from 'hono';

const file = process.argv[2];
if (!file) {
  console.error(
    'Usage: unobase-admin-backend <its config.yaml, as unobase admin writes it>',
  );
  process.exit(2);
}

const app = new Hono();
const unobase = await mountUnobase(app, {
  config: file,
  features: [auth(), admin()],
  // Its redirect to the page, open to all as the page is.
  publicRoutes: ['/'],
});
app.onError(unobaseErrorHandler(unobase));
app.notFound(unobaseNotFoundHandler());
// Its own port: the page is the admin's, at /admin/ as in a project's backend with the admin feature.
app.get('/', (c) => c.redirect('/admin/'));

const server = createServer(getRequestListener(app.fetch));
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
