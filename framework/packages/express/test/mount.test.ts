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

test("Express: a body parser before mountUnobase, which would take the bodies of Unobase's routes, is refused", async () => {
  const parsers = { json: express.json(), urlencoded: express.urlencoded(), text: express.text(), raw: express.raw() };
  for (const [name, parser] of Object.entries(parsers)) {
    for (const path of ['/', '/api', '/api/auth']) {
      const app = express();
      app.use(path, parser);
      await assert.rejects(
        mountUnobase(app, { settings }),
        (e: Error) => /must come before the body parsers/.test(e.message) && e.message.includes(`express.${name}()`),
        `${name} ${path}`,
      );
    }
  }
  // On a path of the project's own, it takes nothing of Unobase's.
  const app = express();
  app.use('/webhook', parsers.raw);
  await (await mountUnobase(app, { settings })).close();
});

test('Express: publicRoutes and the routes of a Router: a misspelled one stops the startup', async () => {
  const start = async (publicRoutes: string[], mounted: 'router' | 'app' | 'expression' = 'router') => {
    const app = express();
    const unobase = await mountUnobase(app, { settings, publicRoutes });
    const items = express.Router().get(['/', '/:id'], (_req, res) => res.json('item'));
    const shop = express.Router().use(['/items', '/things'], items);
    if (mounted === 'router') app.use('/shop', shop);
    else if (mounted === 'expression') app.use(['/shop', /^\/store/], shop);
    else app.use('/shop', express().use(shop));
    try {
      await unobase.start();
    } finally {
      await unobase.close();
    }
  };
  await start(['/shop/items', '/shop/items/:id', '/shop/things/:id']);
  await assert.rejects(start(['/shop/itmes']), /"\/shop\/itmes" is no route of this backend \(its routes: \/shop\/items, \/shop\/things, \/shop\/items\/:id, \/shop\/things\/:id\)/);
  // Another Express app says nothing of its routes, an expression nothing of its paths: it may be one of them.
  await start(['/shop/itmes'], 'app');
  await start(['/store/items'], 'expression');
});

test('Express: a route of a Router on an address the framework answers stops the startup', async () => {
  const app = express();
  const unobase = await mountUnobase(app, { settings });
  app.use('/api', express.Router().get('/health', (_req, res) => res.json('mine')));
  try {
    await assert.rejects(unobase.start(), /your route GET \/api\/health would never run/);
  } finally {
    await unobase.close();
  }
});

test('Express: middleware before mountUnobase is allowed, and the routes after it', async () => {
  const app = express();
  app.use((_req, _res, next) => next());
  const unobase = await mountUnobase(app, { settings });
  app.get('/custom/orders', (_req, res) => res.json([]));
  await unobase.start();
  await unobase.close();
});
