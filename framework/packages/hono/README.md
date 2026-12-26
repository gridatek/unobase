# @unobase/hono

Call `const unobase = await mountUnobase(app, options)` before routes. Use `c.var.unobase.db.transaction(sql => …)` for a transaction as whoever is calling and `roleGuard('admin')` to guard routes. Call `await unobase.start(server)` after routes and before listening. The server argument is optional without realtime. On `SIGTERM` ([the lines to add](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#stopping)), call `server.close(() => void unobase.close())`, then `void unobase.stop()`: the requests in progress keep the database. A route added before `mountUnobase` is refused: it would run without it.

This example queries the shop project's orders.

```ts
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { mountUnobase, roleGuard, unobaseErrorHandler, unobaseNotFoundHandler } from '@unobase/hono';

const app = new Hono();
const unobase = await mountUnobase(app, { features: [auth(), rpc()] });
app.onError(unobaseErrorHandler(unobase)); // errors as the framework's JSON
app.notFound(unobaseNotFoundHandler()); // 404 {"error": "not_found"}
const orders = new Hono();
orders.get('/', roleGuard('admin'), async c => {
  const rows = await c.var.unobase.db.transaction(sql => sql`SELECT * FROM fn.all_orders()`);
  return c.json(rows);
});
app.route('/orders', orders);
await unobase.start();
const server = serve({ fetch: app.fetch, port: unobase.config.port });
```

Requires Node 26 or later. See the [backend guide](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks).
