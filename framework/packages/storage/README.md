# @unobase/storage

`/storage`: files on local disk or S3, their rights in SQL. A feature of a [Unobase](https://github.com/gridatek/unobase) backend: with `@unobase/core`, a backend uses only the features it needs.

```ts
import { createBackend } from '@unobase/core';
import { serve, unobase } from '@unobase/hono';
import { storage } from '@unobase/storage';
import { Hono } from 'hono';

const backend = await createBackend({
  features: [storage()],
});
const app = new Hono();
app.use(unobase(backend));
await serve(app, backend);
```

Works in a Hono, Express, Fastify or NestJS backend, through its adapter (`@unobase/hono`, `@unobase/express`, `@unobase/fastify`). Needs Node 26 or later. Documentation: [storage](https://github.com/gridatek/unobase/blob/main/docs/features/storage.md).
