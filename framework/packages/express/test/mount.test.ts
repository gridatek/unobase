/** Where mountUnobase goes in an Express app: before the routes, which would otherwise run without it. No database. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import express from 'express';

import { TEST_SETTINGS as settings } from '@unobase/testing/settings';

import { mountUnobase } from '../src/index.ts';

const before = /mountUnobase\(app, options\)` must come before the routes, with its `await`/;

test('Express: a route or a router added before mountUnobase, which would skip the access rule, is refused', async () => {
  const first = express();
  first.get('/custom/orders', (_req, res) => res.json([]));
  await assert.rejects(mountUnobase(first, { settings }), (e: Error) => before.test(e.message) && /GET \/custom\/orders/.test(e.message));

  const routed = express();
  routed.use('/orders', express.Router().get('/', (_req, res) => res.json([])));
  await assert.rejects(mountUnobase(routed, { settings }), before);

  // Without its await: the routes are there when it is installed.
  const unawaited = express();
  const pending = mountUnobase(unawaited, { settings });
  unawaited.get('/custom/orders', (_req, res) => res.json([]));
  await assert.rejects(pending, before);
});

test('Express: middleware before mountUnobase is allowed, and the routes after it', async () => {
  const app = express();
  app.use((_req, _res, next) => next());
  const unobase = await mountUnobase(app, { settings });
  app.get('/custom/orders', (_req, res) => res.json([]));
  await unobase.start();
  await unobase.close();
});
