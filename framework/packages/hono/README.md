# @unobase/hono

To keep your own Hono server, call `const ub = await install(app, options)` before routes. Use `c.var.unobase.db.run(sql => …)` for a transaction as the signed-in user and `roleMiddleware('admin')` to guard routes. Call `await ub.start(server)` after routes and before listening. The server argument is optional without realtime. Call `await ub.close()` on shutdown.

## Managed startup

A [Unobase](https://github.com/gridatek/unobase) backend in a [Hono](https://hono.dev) app, served on Node: the framework's routes (`/auth`, `/rpc`, `/storage`…) through a middleware, and the request's user for the project's own routes.

```ts
import { createBackend } from '@unobase/core';
import { requireUser, serve, unobase } from '@unobase/hono';
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import { Hono } from 'hono';

const backend = await createBackend({
  features: [auth(), rpc()],
});
const app = new Hono();
app.use(unobase(backend)); // first
app.get('/custom/hello', (c) => c.json({ hello: requireUser(c).email }));
await serve(app, backend); // errors as JSON, then listens on backend.port
```

Also `requireRole(c, role)`, `userOf(c)` and `sqlOptions(c)`. Needs Node 26 or later. Documentation: [the backend](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks).
