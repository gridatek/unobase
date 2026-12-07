/** The framework scenario (core/test/frameworks.ts) in a Fastify app. Needs Docker. */
import Fastify from 'fastify';

import { ApiError } from '../../core/src/index.ts';
import { frameworkTests } from '../../core/test/frameworks.ts';
import { startDatabase } from '../../core/test/support.ts';
import { requireUser, serve, unobase } from '../src/index.ts';

frameworkTests('Fastify', startDatabase, async (backend) => {
  const app = Fastify();
  await app.register(unobase(backend));
  app.get('/custom/me', async (request) => ({ email: requireUser(request).email }));
  app.post('/custom/echo', async (request) => ({ email: requireUser(request).email, body: request.body }));
  // A string is sent as text by Fastify: the JSON of the string, like the SQL function's answer.
  app.post('/rpc/hello', async (_request, reply) =>
    reply.type('application/json').send(JSON.stringify('Hello from Fastify')),
  );
  app.get('/custom/boom', async () => {
    throw new ApiError(409, 'conflict', 'Boom');
  });
  return serve(app, backend);
});
