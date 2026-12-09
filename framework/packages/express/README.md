# @unobase/express

A [Unobase](https://github.com/gridatek/unobase) backend in an [Express](https://expressjs.com) 5 app: the framework's routes (`/auth`, `/rpc`, `/storage`…) through a middleware, and the request's user for the project's own routes.

```ts
import { resolve } from 'node:path';

import { createBackend } from '@unobase/core';
import { requireUser, serve, unobase } from '@unobase/express';
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import express from 'express';

const backend = await createBackend({
  config: resolve(import.meta.dirname, '../config.yaml'), // written by npx unobase backend-config
  pieces: [auth(), rpc()],
});
const app = express();
app.use(unobase(backend)); // first: before express.json(), the framework's routes read their own bodies
app.use(express.json());
app.get('/custom/hello', (req, res) => {
  res.json({ hello: requireUser(req).email });
});
await serve(app, backend); // unknown paths and errors as JSON, then listens on backend.port
```

Also `requireRole(req, role)`, `userOf(req)` and `sqlOptions(req)`.

**NestJS** (on Express) uses this package too: `app.use(unobase(backend))` after `NestFactory.create(AppModule)`, `requireUser(req)` with `@Req() req` in a controller, and `await serve(app, backend)`, which adds `errorFilter(backend)` (the framework's JSON for every error) and starts the app. Run by Node without a build step: [NestJS](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#nestjs). Needs Node 26 or later. Documentation: [the backend](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks).
