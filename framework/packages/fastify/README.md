# @unobase/fastify

Call `await app.register(unobasePlugin, { features: [auth(), rpc()] })` first. Use `ub.db.transaction(sql => …)` for a transaction as whoever is calling and `roleGuard('admin')` as a preHandler. Fastify starts and stops the runtime with `app.listen()` and `app.close()`. The application runtime is available as `app.ub`. Errors go to the app's logger when it has one, else to the console.

This example queries the shop project's orders.

```ts
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import Fastify from 'fastify';
import { roleGuard, unobaseErrorHandler, unobaseNotFoundHandler, unobasePlugin } from '@unobase/fastify';

const app = Fastify();
await app.register(unobasePlugin, { features: [auth(), rpc()] });
const { ub } = app;
app.setErrorHandler(unobaseErrorHandler(ub)); // errors as the framework's JSON
app.setNotFoundHandler(unobaseNotFoundHandler()); // 404 {"error": "not_found"}
await app.register(async orders => {
  orders.get('/', { preHandler: roleGuard('admin') }, () =>
    ub.db.transaction(sql => sql`SELECT * FROM fn.all_orders()`),
  );
}, { prefix: '/orders' });
await app.listen({ port: ub.config.port });
```

Requires Node 26 or later. See the [backend guide](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks).
