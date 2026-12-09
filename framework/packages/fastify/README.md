# @unobase/fastify

A [Unobase](https://github.com/gridatek/unobase) backend in a [Fastify](https://fastify.dev) 5 app: the framework's routes (`/auth`, `/rpc`, `/storage`…) through a plugin, and the request's user for the project's own routes.

```ts
import { resolve } from 'node:path';

import { createBackend } from '@unobase/core';
import { requireUser, serve, unobase } from '@unobase/fastify';
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import Fastify from 'fastify';

const backend = await createBackend({
  config: resolve(import.meta.dirname, '../config.yaml'), // written by npx unobase backend-config
  pieces: [auth(), rpc()],
});
const app = Fastify();
await app.register(unobase(backend)); // first: an onRequest hook, before Fastify reads the body
app.get('/custom/hello', async (request) => ({ hello: requireUser(request).email }));
await serve(app, backend); // listens on backend.port
```

Also `requireRole(request, role)`, `userOf(request)` and `sqlOptions(request)`. Errors and unknown paths answer the framework's JSON. Needs Node 26 or later. Documentation: [the backend](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks).
