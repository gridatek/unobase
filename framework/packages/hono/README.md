# @unobase/hono

Call `const ub = await install(app, options)` before routes. Use `c.var.unobase.db.run(sql => …)` for a transaction as the signed-in user and `roleMiddleware('admin')` to guard routes. Call `await ub.start(server)` after routes and before listening. The server argument is optional without realtime. Call `await ub.close()` on shutdown.

This example queries the shop project's orders.

```ts
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { install, roleMiddleware, errorHandler } from '@unobase/hono';

const app = new Hono();
const ub = await install(app, { features: [auth(), rpc()] });
app.onError(errorHandler(ub.backend)); // optional JSON error handler
const orders = new Hono();
orders.get('/', roleMiddleware('admin'), async c => {
  const rows = await c.var.unobase.db.run(sql => sql`SELECT * FROM public.all_orders()`);
  return c.json(rows);
});
app.route('/orders', orders);
await ub.start();
const server = serve({ fetch: app.fetch, port: ub.backend.config.port });
```

Requires Node 26 or later. See the [backend guide](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks).
