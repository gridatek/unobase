/**
 * The blog's only server: the API, the browser's files, then React Router's pages, rendered here first.
 *
 * Run: npx nx dev blog-react
 */
import { createServer } from 'node:http';
import { join } from 'node:path';

import { getRequestListener } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { createRequestHandler } from 'react-router';

import { api, ub } from './api';

const pages = createRequestHandler(() => import('virtual:react-router/server-build'), import.meta.env.MODE);

export const app = new Hono();
app.all('/api/*', (c) => api.fetch(c.req.raw, c.env));
// In development, Vite listens and has the browser's files (vite.config.ts).
if (import.meta.env.PROD) app.use(serveStatic({ root: join(import.meta.dirname, '../client') }));
app.all('*', async (c) => {
  const page = await pages(c.req.raw);
  page.headers.set('cache-control', 'private, no-cache'); // it says who is logged in
  return page;
});

if (import.meta.env.PROD) {
  const server = createServer(getRequestListener(app.fetch));
  server.listen(ub.config.port, () => ub.log(`listening on port ${ub.config.port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      // The requests in progress are answered, then the database closes.
      server.close(() => void ub.close());
      void ub.stop();
    });
  }
}
