# @unobase/express

Call `const unobase = await mountUnobase(app, options)` before body parsers and routers. Use `req.unobase.db.transaction(sql => …)` for a transaction as the signed-in user and `roleGuard('admin')` to guard a route. Call `await unobase.start(server)` after routes and before listening. The server argument is optional without realtime. Call `await unobase.close()` on shutdown. For Nest modules, decorators and injectable services, use [@unobase/nestjs](https://github.com/gridatek/unobase/tree/main/framework/packages/nestjs).

This example queries the shop project's orders.

```ts
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import express from 'express';
import { mountUnobase, roleGuard } from '@unobase/express';

const app = express();
const unobase = await mountUnobase(app, { features: [auth(), rpc()] });
app.use(express.json());
const orders = express.Router();
orders.get('/', roleGuard('admin'), async (req, res) => {
  const rows = await req.unobase.db.transaction(sql => sql`SELECT * FROM public.all_orders()`);
  res.json(rows);
});
app.use('/orders', orders);
await unobase.start();
const server = app.listen(unobase.config.port);
```

Requires Node 26 or later. See the [backend guide](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks).
