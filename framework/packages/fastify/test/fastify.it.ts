/** The framework scenario (@unobase/testing, src/frameworks.ts) in a Fastify app. Needs Docker. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';

import { frameworkTests, startDatabase } from '@unobase/testing';

import { ApiError } from '../../core/src/index.ts';
import { roleGuard, unobaseErrorHandler, unobaseNotFoundHandler, unobasePlugin } from '../src/index.ts';

frameworkTests('Fastify', startDatabase, async (options) => {
  const app = Fastify();
  // A plugin without routes may come first.
  app.register(async (child) => {
    child.decorate('something', true);
  });
  await app.register(unobasePlugin, options);
  app.setErrorHandler(unobaseErrorHandler(app.unobase));
  app.setNotFoundHandler(unobaseNotFoundHandler());
  app.get('/custom/me', async (request) => ({ email: request.unobase.requireUser().email }));
  app.post('/custom/echo', async (request) => ({ email: request.unobase.requireUser().email, body: request.body }));
  app.post('/custom/import', { bodyLimit: 200 * 1024 }, async (request) => ({ length: (request.body as { text: string }).text.length }));
  // A string is sent as text by Fastify: the JSON of the string, like the SQL function's answer.
  app.post('/api/rpc/hello', async (_request, reply) =>
    reply.type('application/json').send(JSON.stringify('Hello from Fastify')),
  );
  app.post('/api/rpc/closed', async (_request, reply) => reply.type('application/json').send(JSON.stringify('closed')));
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
  app.get('/custom/taken', async (request) => request.unobase.db.transaction((sql) => sql`SELECT fn.taken()`));
  app.get('/custom/admin', { preHandler: roleGuard('admin') }, async () => 'admin');
  app.get('/custom/crash', async () => {
    throw new Error('secret detail');
  });
  const address = await app.listen({ port: 0, host: '::' });
  return { port: Number(new URL(address).port), close: () => app.close() };
});

test('Fastify: routes added before the plugin, which it would not know, are refused', async () => {
  // Refused when it is registered, before it needs the backend.
  const plugin = unobasePlugin;
  const route = async () => 'private';
  const orders: Record<string, (app: FastifyInstance) => unknown> = {
    'a route first': (app) => app.get('/custom/open/export', route).register(plugin),
    'a plugin with routes first': (app) =>
      app.register(async (child) => void child.get('/custom/open/export', route)).register(plugin),
    'the plugin first, without await': (app) => app.register(plugin).get('/custom/open/export', route),
  };
  for (const [order, build] of Object.entries(orders)) {
    const app = Fastify();
    build(app);
    await assert.rejects(
      async () => app.ready(),
      /Unobase: `await app\.register\(unobasePlugin, options\)` must come before the routes, with its `await`/,
      order,
    );
  }
});
