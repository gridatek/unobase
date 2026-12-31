/** The framework scenario (@unobase/testing, src/frameworks.ts) in a Hono app. Needs Docker. */
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { getRequestListener } from '@hono/node-server';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Hono } from 'hono';
import { basicAuth } from 'hono/basic-auth';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';

import { frameworkTests, listenHttp, nestedTransactions, readStream, startDatabase } from '@unobase/testing';

import { ApiError } from '../../core/src/index.ts';
import { mountUnobase, roleGuard, unobaseErrorHandler, unobaseNotFoundHandler } from '../src/index.ts';

/** The project's own variables, typed as Hono's guide says. */
type Env = { Variables: { requestId: string } };

let base: string;

frameworkTests('Hono', startDatabase, async (options) => {
  const app = new Hono<Env>();
  // The project's own cors(), for one part of it: the headers of both, once.
  app.use('/custom/open/*', cors({ origin: 'https://app.example.com', credentials: true }));
  const ub = await mountUnobase(app, {
    ...options,
    publicRoutes: [...options.publicRoutes!, '/hono/raw', '/hono/own-cache', '/hono/basic', '/hono/teapot', '/hono/bug'],
  });
  app.get('/custom/me', (c) => c.json({ email: ub.getCurrentUserOrThrow().email }));
  app.post('/custom/echo', async (c) => c.json({ email: ub.getCurrentUserOrThrow().email, body: await c.req.json() }));
  app.post('/custom/stream', async (c) => c.json(await readStream(Readable.fromWeb(c.req.raw.body as ReadableStream), ub)));
  app.post('/custom/import', async (c) => c.json({ length: (await c.req.json<{ text: string }>()).text.length }));
  app.get('/custom/open/private', (c) => c.json('private'));
  app.on('GET', ['/custom/open/export', '/custom/open/all', '/custom/open/report-1'], (c) => c.json('private'));
  app.get('/custom/open/pages/*', (c) => c.json('private'));
  app.get('/custom/open/:name', (c) => c.json({ name: c.req.param('name') }));
  app.get('/custom/open/:group/:item', (c) => c.json('private'));
  app.delete('/custom/:kind/:id', (c) => c.json('private'));
  app.get('/custom/boom', () => {
    throw new ApiError(409, 'conflict', 'Boom');
  });
  app.get('/custom/taken', async (c) => c.json(await ub.db.fn.taken()));
  app.get('/custom/admin', roleGuard('admin'), (c) => c.json('admin'));
  app.get('/custom/crash', () => {
    throw new Error('secret detail');
  });
  app.get('/custom/who', async (c) => c.json((await ub.db.transaction((sql) => sql`SELECT ub.user_id() AS id`))[0]));
  app.get('/custom/limited', async (c) => {
    await ub.rateLimitOrThrow('limited', 1, 'hour');
    return c.json('done');
  });
  app.get('/custom/nested', async (c) => c.json(await nestedTransactions(ub.db)));
  app.on(['GET', 'POST'], '/custom/work/:seconds', async (c) => {
    await ub.db.transaction((sql) => sql`SELECT fn.work(${Number(c.req.param('seconds'))})`);
    return c.json('done');
  });
  app.get('/custom/busy', () => {
    throw new HTTPException(503, { message: 'Back in 5 minutes' });
  });
  // Hono's own ways.
  app.get('/hono/raw', () => new Response('raw'));
  app.get('/hono/own-cache', (c) => c.json('cached', 200, { 'Cache-Control': 'public, max-age=60' }));
  app.get('/hono/basic', basicAuth({ username: 'ada', password: 'secret' }), (c) => c.json('in'));
  app.get('/hono/teapot', () => {
    throw new HTTPException(418, { message: 'A teapot' });
  });
  app.post('/hono/bug', async (c) => {
    await c.req.json();
    return c.json(JSON.parse('not the body'));
  });
  app.onError(unobaseErrorHandler(ub));
  app.notFound(unobaseNotFoundHandler());
  const server = await listenHttp(createServer(getRequestListener(app.fetch)), ub);
  base = `http://localhost:${server.port}`;
  return server;
});

const page = { headers: { Origin: 'https://app.example.com' } };

test('Hono: a route that makes its own Response has the CORS headers too', async () => {
  const response = await fetch(`${base}/hono/raw`, page);
  assert.equal(await response.text(), 'raw');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'https://app.example.com');
  assert.equal(response.headers.get('Access-Control-Allow-Credentials'), 'true');
  assert.equal(response.headers.get('Vary'), 'Origin');
});

test("Hono: the project's own cors() besides: each header once, or browsers refuse the answer", async () => {
  const response = await fetch(`${base}/custom/open/tea`, page);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'https://app.example.com');
  assert.equal(response.headers.get('Access-Control-Allow-Credentials'), 'true');
  // Its cors() comes first, so it adds its own at the very end: the same name twice is fine there.
  assert.deepEqual([...new Set(response.headers.get('Vary')!.split(', '))], ['Origin']);
});

test("Hono: a route's own Cache-Control stays", async () => {
  assert.equal((await fetch(`${base}/hono/own-cache`)).headers.get('Cache-Control'), 'public, max-age=60');
});

test("Hono: an HTTPException keeps its own response: basicAuth's makes the browser ask for the password", async () => {
  const refused = await fetch(`${base}/hono/basic`, page);
  assert.equal(refused.status, 401);
  assert.match(refused.headers.get('WWW-Authenticate') ?? '', /^Basic /);
  assert.equal(refused.headers.get('Access-Control-Allow-Origin'), 'https://app.example.com');
  const teapot = await fetch(`${base}/hono/teapot`);
  assert.deepEqual([teapot.status, await teapot.json()], [418, { error: 'http_error', message: 'A teapot' }]);
});

test("Hono: a JSON the route itself can't read is still a bug, not the caller's mistake", async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const response = await fetch(`${base}/hono/bug`, { method: 'POST', body: '{"a":1}' });
  assert.equal(response.status, 500);
  assert.equal(logged.mock.callCount(), 1);
});
