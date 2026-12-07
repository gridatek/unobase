/** The framework scenario (core/test/frameworks.ts) in a Hono app. Needs Docker. */
import { Hono } from 'hono';

import { ApiError } from '../../core/src/index.ts';
import { frameworkTests } from '../../core/test/frameworks.ts';
import { startDatabase } from '../../core/test/support.ts';
import { requireUser, serve, unobase } from '../src/index.ts';

frameworkTests('Hono', startDatabase, (backend) => {
  const app = new Hono();
  app.use(unobase(backend));
  app.get('/custom/me', (c) => c.json({ email: requireUser(c).email }));
  app.post('/custom/echo', async (c) => c.json({ email: requireUser(c).email, body: await c.req.json() }));
  app.post('/rpc/hello', (c) => c.json('Hello from Hono'));
  app.get('/custom/boom', () => {
    throw new ApiError(409, 'conflict', 'Boom');
  });
  return serve(app, backend);
});
