# @unobase/express

To keep your Express server, call `const ub = await install(app, options)` before body parsers and routers. Use `req.unobase.db.run(sql => …)` for a transaction as the signed-in user and `roleMiddleware('admin')` to guard a route. Call `await ub.start(server)` after routes and before listening. The server argument is optional without realtime. Call `await ub.close()` on shutdown. For Nest modules, decorators and injectable services, use [@unobase/nestjs](https://github.com/gridatek/unobase/tree/main/framework/packages/nestjs).

## Managed startup

A [Unobase](https://github.com/gridatek/unobase) backend in an [Express](https://expressjs.com) 5 app: the framework's routes (`/auth`, `/rpc`, `/storage`…) through a middleware, and the request's user for the project's own routes.

```ts
import { createBackend } from '@unobase/core';
import { requireUser, serve, unobase } from '@unobase/express';
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import express from 'express';

const backend = await createBackend({
  features: [auth(), rpc()],
});
const app = express();
app.use(unobase(backend)); // first: before express.json(), the framework's routes read their own bodies
app.use(express.json({ limit: backend.config.maxBodySizeKb * 1024 }));
app.get('/custom/hello', (req, res) => {
  res.json({ hello: requireUser(req).email });
});
await serve(app, backend); // unknown paths and errors as JSON, then listens on backend.port
```

Also `requireRole(req, role)`, `userOf(req)` and `sqlOptions(req)`.

**NestJS** (on Express) uses this package too: `app.use(unobase(backend))` after `NestFactory.create(AppModule)`, `requireUser(req)` with `@Req() req` in a controller, and `await serve(app, backend)`, which adds `errorFilter(backend)` (the framework's JSON for every error) and starts the app. Run by Node without a build step: [NestJS](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#nestjs). Needs Node 26 or later. Documentation: [the backend](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks).
