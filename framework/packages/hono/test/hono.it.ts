/** The framework scenario (@unobase/testing, src/frameworks.ts) in a Hono app. Needs Docker. */
import { createServer } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import { Hono } from 'hono';

import { frameworkTests, listenHttp, startDatabase } from '@unobase/testing';

import { ApiError } from '../../core/src/index.ts';
import { mountUnobase, roleGuard, unobaseErrorHandler, unobaseNotFoundHandler } from '../src/index.ts';

frameworkTests('Hono', startDatabase, async (options) => {
  const app = new Hono();
  const runtime = await mountUnobase(app, options);
  app.get('/custom/me', (c) => c.json({ email: c.var.unobase.requireUser().email }));
  app.post('/custom/echo', async (c) => c.json({ email: c.var.unobase.requireUser().email, body: await c.req.json() }));
  app.post('/custom/import', async (c) => c.json({ length: (await c.req.json<{ text: string }>()).text.length }));
  app.post('/api/rpc/hello', (c) => c.json('Hello from Hono'));
  app.post('/api/rpc/closed', (c) => c.json('closed'));
  app.get('/custom/open/private', (c) => c.json('private'));
  app.on('GET', ['/custom/open/export', '/custom/open/all', '/custom/open/report-1'], (c) => c.json('private'));
  app.get('/custom/open/pages/*', (c) => c.json('private'));
  app.get('/custom/open/:name', (c) => c.json({ name: c.req.param('name') }));
  app.get('/custom/open/:group/:item', (c) => c.json('private'));
  app.delete('/custom/:kind/:id', (c) => c.json('private'));
  app.get('/custom/boom', () => {
    throw new ApiError(409, 'conflict', 'Boom');
  });
  app.get('/custom/taken', async (c) => c.json(await c.var.unobase.db.transaction((sql) => sql`SELECT fn.taken()`)));
  app.get('/custom/admin', roleGuard('admin'), (c) => c.json('admin'));
  app.get('/custom/crash', () => {
    throw new Error('secret detail');
  });
  app.onError(unobaseErrorHandler(runtime));
  app.notFound(unobaseNotFoundHandler());
  return listenHttp(createServer(getRequestListener(app.fetch)), runtime);
});
