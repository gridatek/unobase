# @unobase/express

Call `const unobase = await mountUnobase(app, options)` before body parsers and routers: one added before is refused, as Unobase's routes would get an empty body, or yours run without it. Use `req.unobase.db.transaction(sql => …)` for a transaction as whoever is calling and `roleGuard('admin')` to guard a route. Call `await unobase.start(server)` after routes and before listening. The server argument is optional without realtime. On `SIGTERM` ([the lines to add](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#stopping)), call `server.close(() => void unobase.close())`, then `void unobase.stop()`: the requests in progress keep the database. Without `unobaseErrorHandler`, Express answers errors with its HTML page. For Nest modules, decorators and injectable services, use [@unobase/nestjs](https://github.com/gridatek/unobase/tree/main/framework/packages/nestjs).

This example queries the shop project's orders.

```ts
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import express from 'express';
import { mountUnobase, roleGuard, unobaseErrorHandler, unobaseNotFoundHandler } from '@unobase/express';

const app = express();
const unobase = await mountUnobase(app, { features: [auth(), rpc()] });
app.use(express.json());
const orders = express.Router();
orders.get('/', roleGuard('admin'), async (req, res) => {
  const rows = await req.unobase.db.transaction(sql => sql`SELECT * FROM fn.all_orders()`);
  res.json(rows);
});
app.use('/orders', orders);
app.use(unobaseNotFoundHandler()); // last: 404 {"error": "not_found"}
app.use(unobaseErrorHandler(unobase)); // errors as the framework's JSON
await unobase.start();
const server = app.listen(unobase.config.port);
```

Requires Node 26 or later. See the [backend guide](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks).
