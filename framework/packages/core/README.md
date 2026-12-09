# @unobase/core

What every [Unobase](https://github.com/gridatek/unobase) backend needs: settings, the database (run as the user, so row-level security applies), errors, the user of a request, CORS, and `createBackend()` with the pieces the backend uses, each a package of its own: `@unobase/auth`, `rpc`, `storage`, `realtime`, `jobs`, `email`, `openapi`, `admin`. The framework's SQL comes with it (`sql/`).

The pieces' routes run on the web's standard `Request` and `Response`, so that the backend's own app can be in any of the supported frameworks, through its adapter: `@unobase/hono`, `@unobase/express` or `@unobase/fastify`.

```ts
import { resolve } from 'node:path';

import { createBackend } from '@unobase/core';
import { auth } from '@unobase/auth';
import { requireUser, serve, unobase } from '@unobase/hono';
import { rpc } from '@unobase/rpc';
import { Hono } from 'hono';

const backend = await createBackend({
  config: resolve(import.meta.dirname, '../config.yaml'), // written by npx unobase backend-config
  pieces: [auth(), rpc()],
});
const app = new Hono();
app.use(unobase(backend));
app.get('/custom/hello', (c) => c.json({ hello: requireUser(c).email }));
await serve(app, backend);
```

Your backend, in Hono, Express, Fastify or NestJS, uses it through an adapter (`@unobase/hono`, `@unobase/express`, `@unobase/fastify`); `npx unobase init` makes the project's `unobase/` folder, and `npx unobase backend-config` writes the backend's `config.yaml` from it. Needs Node 26 or later. Documentation: [the backend](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md), [configuration](https://github.com/gridatek/unobase/blob/main/docs/get-started/configuration.md).
