/** The framework scenario (@unobase/testing, src/frameworks.ts) in a Fastify app. Needs Docker. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';

import { frameworkTests, nestedTransactions, readStream, startDatabase } from '@unobase/testing';

import { TEST_SETTINGS } from '@unobase/testing/settings';

import { ApiError } from '../../core/src/index.ts';
import { roleGuard, unobaseErrorHandler, unobaseNotFoundHandler, unobasePlugin } from '../src/index.ts';

frameworkTests('Fastify', startDatabase, async (options) => {
  const app = Fastify();
  // A plugin without routes may come first.
  app.register(async (child) => {
    child.decorate('something', true);
  });
  await app.register(unobasePlugin, options);
  const { ub } = app;
  app.setErrorHandler(unobaseErrorHandler(ub));
  app.setNotFoundHandler(unobaseNotFoundHandler());
  app.get('/custom/me', async () => ({ email: ub.getCurrentUserOrThrow().email }));
  app.post('/custom/echo', async (request) => ({ email: ub.getCurrentUserOrThrow().email, body: request.body }));
  app.addContentTypeParser('text/raw', (_request, _body, done) => done(null));
  app.post('/custom/stream', (request) => readStream(request.raw, ub));
  app.post('/custom/import', { bodyLimit: 200 * 1024 }, async (request) => ({ length: (request.body as { text: string }).text.length }));
  // In a plugin: Fastify adds its routes when the app is ready. A string is sent as text by Fastify: here, its JSON.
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
  app.get('/custom/taken', async () => ub.db.fn.taken());
  app.get('/custom/admin', { preHandler: roleGuard('admin') }, async () => 'admin');
  app.get('/custom/crash', async () => {
    throw new Error('secret detail');
  });
  app.get('/custom/who', async () => (await ub.db.transaction((sql) => sql`SELECT ub.user_id() AS id`))[0]);
  app.get('/custom/limited', async () => {
    await ub.rateLimitOrThrow('limited', 1, 'hour');
    return { done: true };
  });
  app.get('/custom/nested', () => nestedTransactions(ub.db));
  const work = async (request: FastifyRequest) => {
    const seconds = Number((request.params as { seconds: string }).seconds);
    await ub.db.transaction((sql) => sql`SELECT fn.work(${seconds})`);
    return { done: true };
  };
  app.get('/custom/work/:seconds', work);
  app.post('/custom/work/:seconds', work);
  app.get('/custom/busy', async () => {
    throw Object.assign(new Error('Back in 5 minutes'), { statusCode: 503 });
  });
  const address = await app.listen({ port: 0, host: '::' });
  return { port: Number(new URL(address).port), close: () => app.close() };
});

test("Fastify: a bug goes to the app's logger, when it has one", async (t) => {
  const printed = t.mock.method(console, 'error', () => {});
  const lines: string[] = [];
  for (const logger of [{ stream: { write: (line: string) => void lines.push(line) } }, false] as const) {
    const app = Fastify({ logger });
    await app.register(unobasePlugin, { settings: TEST_SETTINGS });
    app.setErrorHandler(unobaseErrorHandler(app.ub));
    app.get('/crash', async () => {
      throw new Error('secret detail');
    });
    assert.equal((await app.inject('/crash')).statusCode, 500);
    await app.close();
  }
  const errors = lines.map((line) => JSON.parse(line) as { level: number; reqId?: string; err?: { message: string } }).filter(({ level }) => level >= 50);
  assert.deepEqual(errors.map(({ err }) => err?.message), ['secret detail']);
  assert.ok(errors[0]!.reqId);
  // Without a logger, the console: never nowhere.
  assert.equal(printed.mock.callCount(), 1);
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
