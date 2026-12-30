/** The framework scenario (@unobase/testing, src/frameworks.ts) in an Express app. Needs Docker. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { join } from 'node:path';
import express from 'express';

import { frameworkTests, listenHttp, nestedTransactions, readStream, startDatabase } from '@unobase/testing';

import { ApiError } from '../../core/src/index.ts';
import { mountUnobase, roleGuard, unobaseErrorHandler, unobaseNotFoundHandler } from '../src/index.ts';

let base: string;
let left: Record<'arrived' | 'asked', PromiseWithResolvers<string>>;

frameworkTests('Express', startDatabase, async (options) => {
  const app = express();
  // Some hosts and middleware read the body before the app does.
  app.use(async (req, _res, next) => {
    if (req.headers['x-read-before']) for await (const _chunk of req);
    next();
  });
  // A webhook's own parser may come first: not on a path of the framework.
  app.use('/express/webhook', express.raw({ type: '*/*' }));
  const ub = await mountUnobase(app, {
    ...options,
    publicRoutes: [...options.publicRoutes!, '/express/webhook', '/express/outer/inner/routed', '/express/shop/items/:id', '/express/file', '/express/left'],
  });
  app.use('/custom/import', express.json({ limit: 200 * 1024 }));
  app.use(express.json());
  app.get('/custom/me', (_req, res) => {
    res.json({ email: ub.getCurrentUserOrThrow().email });
  });
  app.post('/custom/echo', (req, res) => {
    res.json({ email: ub.getCurrentUserOrThrow().email, body: req.body });
  });
  app.post('/custom/stream', async (req, res) => {
    res.json(await readStream(req, ub));
  });
  app.post('/custom/import', (req, res) => {
    res.json({ length: (req.body as { text: string }).text.length });
  });
  app.get('/custom/open/private', (_req, res) => {
    res.json('private');
  });
  app.get(['/custom/open/export', '/custom/open/all'], (_req, res) => {
    res.json('private');
  });
  app.get(/^\/custom\/open\/report-\d+$/, (_req, res) => {
    res.json('private');
  });
  app.all('/custom/open/pages{/*rest}', (_req, res) => {
    res.json('private');
  });
  app.get('/custom/open/:group/:item', (_req, res) => {
    res.json('private');
  });
  app.delete('/custom/:kind/:id', (_req, res) => {
    res.json('private');
  });
  app.get('/custom/open/:name', (req, res) => {
    res.json({ name: req.params.name });
  });
  app.get('/custom/boom', () => {
    throw new ApiError(409, 'conflict', 'Boom');
  });
  app.get('/custom/taken', async (_req, res) => {
    res.json(await ub.db.fn.taken());
  });
  app.get('/custom/admin', roleGuard('admin'), (_req, res) => {
    res.json('admin');
  });
  app.get('/custom/crash', () => {
    throw new Error('secret detail');
  });
  app.get('/custom/who', async (_req, res) => {
    res.json((await ub.db.transaction((sql) => sql`SELECT ub.user_id() AS id`))[0]);
  });
  app.get('/custom/limited', async (_req, res) => {
    await ub.rateLimitOrThrow('limited', 1, 'hour');
    res.json('done');
  });
  app.get('/custom/nested', async (_req, res) => {
    res.json(await nestedTransactions(ub.db));
  });
  const work: express.RequestHandler<{ seconds: string }> = async (req, res) => {
    await ub.db.transaction((sql) => sql`SELECT fn.work(${Number(req.params.seconds)})`);
    res.json('done');
  };
  app.route('/custom/work/:seconds').get(work).post(work);
  app.get('/custom/busy', () => {
    throw Object.assign(new Error('Back in 5 minutes'), { status: 503 });
  });
  // In Routers, one inside the other.
  const inner = express.Router();
  inner.post('/routed', (_req, res) => {
    res.json('routed');
  });
  const outer = express.Router();
  outer.use('/inner', inner);
  app.use('/express/outer', outer);
  const shop = express.Router();
  shop.get('/items/:id', (req, res) => {
    res.json(req.params.id);
  });
  shop.get('/items/secret', (_req, res) => {
    res.json('private');
  });
  app.use('/express/shop', shop);
  app.post('/express/webhook', (req, res) => {
    res.json({ bytes: (req.body as Buffer).length });
  });
  app.get('/express/left', (_req, res) => {
    res.on('close', () => {
      try {
        left.asked.resolve(ub.getCurrentUser()?.id ?? 'a visitor');
      } catch (error) {
        left.asked.reject(error);
      }
    });
    left.arrived.resolve('');
  });
  app.get('/express/file', (_req, res) => {
    res.sendFile(join(import.meta.dirname, 'no-such-file.txt'));
  });
  app.use(unobaseNotFoundHandler());
  app.use(unobaseErrorHandler(ub));
  const server = await listenHttp(createServer(app), ub);
  base = `http://localhost:${server.port}`;
  return server;
});

test('Express: the routes of an express.Router are known: publicRoutes', async () => {
  const routed = await fetch(`${base}/express/outer/inner/routed`, { method: 'POST' });
  assert.deepEqual([routed.status, await routed.json()], [200, 'routed']);
  assert.equal(await (await fetch(`${base}/express/shop/items/tea`)).json(), 'tea');
  // Another route of the Router answers it too: both must be listed.
  assert.equal((await fetch(`${base}/express/shop/items/secret`)).status, 401);
});

test('Express: who is calling is known when they leave before the answer too', async () => {
  left = { arrived: Promise.withResolvers(), asked: Promise.withResolvers() };
  const caller = new AbortController();
  const answer = fetch(`${base}/express/left`, { signal: caller.signal });
  await left.arrived.promise;
  caller.abort();
  await assert.rejects(answer);
  assert.equal(await left.asked.promise, 'a visitor');
});

test('Express: a body read before Unobase is said, not taken for an empty one', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const headers = { 'Content-Type': 'application/json', 'X-Read-Before': '1' };
  for (const [path, body] of [['/api/rpc/echo_public', '{"name":"Ada"}'], ['/api/auth/sign-in/email', '{"email":"a@example.com","password":"correct-horse-battery"}']] as const) {
    logged.mock.resetCalls();
    const response = await fetch(`${base}${path}`, { method: 'POST', headers, body });
    assert.equal(response.status, 500, path);
    assert.match(logged.mock.calls.map((c) => c.arguments.map(String).join(' ')).join('\n'), /install Unobase before the body parser/, path);
  }
  // A parser on a path of the project's own may come first.
  const hook = await fetch(`${base}/express/webhook`, { method: 'POST', body: '12345' });
  assert.deepEqual(await hook.json(), { bytes: 5 });
});

test("Express: a file that isn't there: a 404 without its path on the server", async () => {
  const response = await fetch(`${base}/express/file`);
  assert.deepEqual([response.status, await response.json()], [404, { error: 'not_found', message: 'Not Found' }]);
});
