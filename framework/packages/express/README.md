# @unobase/express

A [Unobase](https://github.com/klagrida/unobase) backend in an [Express](https://expressjs.com) 5 app: the framework's routes (`/auth`, `/rpc`, `/storage`…) through a middleware, and the request's user for the project's own routes.

```ts
import { createBackend } from '@unobase/core';
import { requireUser, serve, unobase } from '@unobase/express';
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import express from 'express';

const backend = await createBackend({ pieces: [auth(), rpc()] });
const app = express();
app.use(unobase(backend)); // first: before express.json(), the framework's routes read their own bodies
app.use(express.json());
app.get('/custom/hello', (req, res) => {
  res.json({ hello: requireUser(req).email });
});
await serve(app, backend); // unknown paths and errors as JSON, then listens on UB_BACKEND_PORT
```

Also `requireRole(req, role)`, `userOf(req)` and `sqlOptions(req)`. `npx @unobase/cli new backend --framework express` generates such a backend.

**NestJS** (on Express) uses this package too: `app.use(unobase(backend))` after `NestFactory.create(AppModule)`, `requireUser(req)` with `@Req() req` in a controller, and `await serve(app, backend)`, which adds `errorFilter(backend)` (the framework's JSON for every error) and starts the app. `npx @unobase/cli new backend --framework nestjs` generates one, run by Node without a build step ([NestJS](https://github.com/klagrida/unobase/blob/main/docs/backend.md#nestjs)). Needs Node 26 or later. Documentation: [the backend](https://github.com/klagrida/unobase/blob/main/docs/backend.md#frameworks).
