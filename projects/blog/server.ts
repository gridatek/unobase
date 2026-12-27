/**
 * The blog's only server: the API, the browser's files, then Angular's pages, rendered here first.
 *
 * Run: npx nx dev blog
 */
import { createServer } from 'node:http';
import { join } from 'node:path';

import { AngularAppEngine, createRequestHandler } from '@angular/ssr';
import { isMainModule } from '@angular/ssr/node';
import { getRequestListener } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';

import { startApi } from './api';

/** Run by Node; else by Angular's development server, which listens itself and has the browser's files. */
const isMain = isMainModule(import.meta.url);

async function start() {
  const { api, ub } = await startApi(isMain ? undefined : 'projects/blog/api/config.yaml');
  // Angular renders for its own address only: unobase.yaml's `frontend.url`.
  const pages = new AngularAppEngine({ allowedHosts: [new URL(ub.config.appUrl).host] });

  const app = new Hono();
  app.all('/api/*', (c) => api.fetch(c.req.raw, c.env));
  if (isMain) app.use(serveStatic({ root: join(import.meta.dirname, '../browser') }));
  app.get('*', async (c) => {
    const page = await pages.handle(c.req.raw);
    page?.headers.set('cache-control', 'private, no-cache'); // it says who is logged in
    return page ?? c.notFound();
  });
  return { app, ub };
}

/** What `nx serve` calls. Started by the first request: Angular's build loads this file too, without a database. */
let started: ReturnType<typeof start> | undefined;
export const reqHandler = createRequestHandler(async (request) => (await (started ??= start())).app.fetch(request));

if (isMain) {
  const { app, ub } = await start();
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
