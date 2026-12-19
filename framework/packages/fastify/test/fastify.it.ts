/** The framework scenario (@unobase/testing, src/frameworks.ts) in a Fastify app. Needs Docker. */
import Fastify, { type FastifyReply } from 'fastify';

import { frameworkTests, startDatabase } from '@unobase/testing';

import { ApiError } from '../../core/src/index.ts';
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
  app.post('/rpc/closed', async (_request, reply) => reply.type('application/json').send(JSON.stringify('closed')));
  // In a plugin: Fastify adds its routes when the app is ready.
  app.register(async (child) => {
    child.get('/custom/open/private', async (_request, reply) => reply.type('application/json').send(JSON.stringify('private')));
    const closed = async (_request: unknown, reply: FastifyReply) => reply.type('application/json').send(JSON.stringify('private'));
    for (const name of ['export', 'all', 'report-1']) child.get(`/custom/open/${name}`, closed);
    child.all('/custom/open/pages*', closed);
    child.get('/custom/open/:group/:item', closed);
    child.delete('/custom/:kind/:id', closed);
    child.get('/custom/open/:name', async (request) => ({ name: (request.params as { name: string }).name }));
  });
  app.get('/custom/boom', async () => {
    throw new ApiError(409, 'conflict', 'Boom');
  });
  return serve(app, backend);
});
