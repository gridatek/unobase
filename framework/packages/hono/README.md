# @unobase/hono

A [Unobase](https://github.com/gridatek/unobase) backend in a [Hono](https://hono.dev) app, served on Node: the framework's routes (`/auth`, `/rpc`, `/storage`…) through a middleware, and the request's user for the project's own routes.

```ts
import { resolve } from 'node:path';

import { createBackend } from '@unobase/core';
import { requireUser, serve, unobase } from '@unobase/hono';
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import { Hono } from 'hono';

const backend = await createBackend({
  config: resolve(import.meta.dirname, '../config.yaml'), // written by npx unobase backend-config
  pieces: [auth(), rpc()],
});
const app = new Hono();
app.use(unobase(backend)); // first
app.get('/custom/hello', (c) => c.json({ hello: requireUser(c).email }));
await serve(app, backend); // errors as JSON, then listens on backend.port
```

Also `requireRole(c, role)`, `userOf(c)` and `sqlOptions(c)`. Needs Node 26 or later. Documentation: [the backend](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks).
