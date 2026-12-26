# @unobase/hono

Call `const ub = await mountUnobase(app, options)` before routes. Use `ub.db.transaction(sql => …)` for a transaction as whoever is calling and `roleGuard('admin')` to guard routes. Call `await ub.start(server)` after routes and before listening. The server argument is optional without realtime. On `SIGTERM` ([the lines to add](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#stopping)), call `server.close(() => void ub.close())`, then `void ub.stop()`: the requests in progress keep the database. A route added before `mountUnobase` is refused: it would run without it.

This example queries the shop project's orders.

```ts
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { mountUnobase, roleGuard, unobaseErrorHandler, unobaseNotFoundHandler } from '@unobase/hono';

const app = new Hono();
const ub = await mountUnobase(app, { features: [auth(), rpc()] });
app.onError(unobaseErrorHandler(ub)); // errors as the framework's JSON
app.notFound(unobaseNotFoundHandler()); // 404 {"error": "not_found"}
const orders = new Hono();
orders.get('/', roleGuard('admin'), async c => {
  const rows = await ub.db.transaction(sql => sql`SELECT * FROM fn.all_orders()`);
  return c.json(rows);
});
app.route('/orders', orders);
await ub.start();
const server = serve({ fetch: app.fetch, port: ub.config.port });
```

Requires Node 26 or later. See the [backend guide](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks).
