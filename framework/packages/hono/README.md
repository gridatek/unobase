# @unobase/hono

A [Unobase](https://github.com/klagrida/unobase) backend in a [Hono](https://hono.dev) app, served on Node: the framework's routes (`/auth`, `/rpc`, `/storage`…) through a middleware, and the request's user for the project's own routes.

```ts
import { createBackend } from '@unobase/core';
import { requireUser, serve, unobase } from '@unobase/hono';
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import { Hono } from 'hono';

const backend = await createBackend({ pieces: [auth(), rpc()] });
const app = new Hono();
app.use(unobase(backend)); // first
app.get('/custom/hello', (c) => c.json({ hello: requireUser(c).email }));
await serve(app, backend); // errors as JSON, then listens on UB_BACKEND_PORT
```

Also `requireRole(c, role)`, `userOf(c)` and `sqlOptions(c)`. `npx @unobase/cli new backend --framework hono` generates such a backend. Needs Node 26 or later. Documentation: [the backend](https://github.com/klagrida/unobase/blob/main/docs/backend.md#frameworks).
