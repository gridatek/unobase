# @unobase/storage

`/api/storage`: files on local disk or S3, their rights in SQL. A feature of a [Unobase](https://github.com/gridatek/unobase) backend: with `@unobase/core`, a backend uses only the features it needs.

```ts
import { serve } from '@hono/node-server';
import { mountUnobase } from '@unobase/hono';
import { auth } from '@unobase/auth';
import { storage } from '@unobase/storage';
import { Hono } from 'hono';

const app = new Hono();
const unobase = await mountUnobase(app, {
  features: [auth(), storage()],
});
await unobase.start();
const server = serve({ fetch: app.fetch, port: unobase.config.port });
```

On `SIGTERM` ([the lines to add](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#stopping)), call `server.close(() => void unobase.close())`, then `void unobase.stop()`. See the [Hono, Express, Fastify and NestJS integrations](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks). Needs Node 26 or later. Documentation: [storage](https://github.com/gridatek/unobase/blob/main/docs/features/storage.md).
