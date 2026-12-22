/** Where mountUnobase goes in a Hono app: before the routes, which would otherwise run without it. No database. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Hono } from 'hono';

import { TEST_SETTINGS as settings } from '@unobase/testing/settings';

import { mountUnobase } from '../src/index.ts';

const before = /mountUnobase\(app, options\)` must come before the routes, with its `await`/;

test('Hono: a route added before mountUnobase, which would skip the access rule, is refused', async () => {
  const first = new Hono();
  first.get('/custom/orders', (c) => c.json([]));
  await assert.rejects(mountUnobase(first, { settings }), (e: Error) => before.test(e.message) && /GET \/custom\/orders/.test(e.message));

  // A sub-app's routes are the app's.
  const mounted = new Hono();
  mounted.route('/orders', new Hono().get('/', (c) => c.json([])));
  await assert.rejects(mountUnobase(mounted, { settings }), before);

  // Without its await: the routes are there when it is installed.
  const unawaited = new Hono();
  const pending = mountUnobase(unawaited, { settings });
  unawaited.get('/custom/orders', (c) => c.json([]));
  await assert.rejects(pending, before);
});

test('Hono: middleware before mountUnobase is allowed, and the routes after it', async () => {
  const app = new Hono();
  app.use(async (_c, next) => next());
  app.use('/custom/*', async (_c, next) => next());
  const unobase = await mountUnobase(app, { settings });
  app.get('/custom/orders', (c) => c.json([]));
  await unobase.start();
  await unobase.close();
});
