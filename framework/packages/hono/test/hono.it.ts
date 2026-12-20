/** The framework scenario (@unobase/testing, src/frameworks.ts) in a Hono app. Needs Docker. */
import { Hono } from 'hono';

import { frameworkTests, startDatabase } from '@unobase/testing';

import { ApiError } from '../../core/src/index.ts';
import { requireUser, serve, unobase } from '../src/index.ts';

frameworkTests('Hono', startDatabase, (backend) => {
  const app = new Hono();
  app.use(unobase(backend));
  app.get('/custom/me', (c) => c.json({ email: requireUser(c).email }));
  app.post('/custom/echo', async (c) => c.json({ email: requireUser(c).email, body: await c.req.json() }));
  app.post('/custom/import', async (c) => c.json({ length: (await c.req.json<{ text: string }>()).text.length }));
  app.post('/rpc/hello', (c) => c.json('Hello from Hono'));
  app.post('/rpc/closed', (c) => c.json('closed'));
  app.get('/custom/open/private', (c) => c.json('private'));
  app.on('GET', ['/custom/open/export', '/custom/open/all', '/custom/open/report-1'], (c) => c.json('private'));
  app.get('/custom/open/pages/*', (c) => c.json('private'));
  app.get('/custom/open/:name', (c) => c.json({ name: c.req.param('name') }));
  app.get('/custom/open/:group/:item', (c) => c.json('private'));
  app.delete('/custom/:kind/:id', (c) => c.json('private'));
  app.get('/custom/boom', () => {
    throw new ApiError(409, 'conflict', 'Boom');
  });
  return serve(app, backend);
});
