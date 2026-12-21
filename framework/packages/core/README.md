# @unobase/core

Use `createUnobase(options)` when the application owns its HTTP server or runs as a standalone worker. Each runtime has its own pool and feature instances. Call `await ub.start()` for a worker and `await ub.close()` on shutdown. For HTTP, follow the [native startup examples](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#native-startup) for your framework.

## Managed startup

What every [Unobase](https://github.com/gridatek/unobase) backend needs: settings, the database (run as the user, so row-level security applies), errors, the user of a request, CORS, and `createBackend()` with the features the backend uses, each a package of its own: `@unobase/auth`, `rpc`, `storage`, `realtime`, `jobs`, `email`, `openapi`, `admin`. The framework's SQL comes with it (`sql/`).

The features' routes run on the web's standard `Request` and `Response`, so that the backend's own app can be in any of the supported frameworks, through its adapter: `@unobase/hono`, `@unobase/express`, `@unobase/fastify` or `@unobase/nestjs`.

```ts
import { createBackend } from '@unobase/core';
import { auth } from '@unobase/auth';
import { requireUser, serve, unobase } from '@unobase/hono';
import { rpc } from '@unobase/rpc';
import { Hono } from 'hono';

const backend = await createBackend({
  features: [auth(), rpc()],
});
const app = new Hono();
app.use(unobase(backend));
app.get('/custom/hello', (c) => c.json({ hello: requireUser(c).email }));
await serve(app, backend);
```

Your backend, in Hono, Express, Fastify or NestJS, uses it through an adapter (`@unobase/hono`, `@unobase/express`, `@unobase/fastify`); `npx unobase init` makes the project's `unobase/` folder, and `npx unobase backend-config` writes the backend's `config.yaml` from it. Needs Node 26 or later. Documentation: [the backend](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md), [configuration](https://github.com/gridatek/unobase/blob/main/docs/get-started/configuration.md).
