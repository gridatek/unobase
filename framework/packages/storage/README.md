# @unobase/storage

`/api/storage`: files on local disk or S3, their rights in SQL. A feature of a [Unobase](https://github.com/gridatek/unobase) backend: with `@unobase/core`, a backend uses only the features it needs.

```ts
import { serve } from '@hono/node-server';
import { mountUnobase } from '@unobase/hono';
import { auth } from '@unobase/auth';
import { storage } from '@unobase/storage';
import { Hono } from 'hono';

const app = new Hono();
const ub = await mountUnobase(app, {
  features: [auth(), storage()],
});
await ub.start();
const server = serve({ fetch: app.fetch, port: ub.config.port });
```

For [logical buckets](https://github.com/gridatek/unobase/blob/main/docs/features/storage.md#logical-buckets), pass upload rules to `storage({ buckets })`. Install the optional peer `sharp` in backends that configure `image`. A named bucket can require a role, narrow the upload limits and expire abandoned files.

On `SIGTERM` ([the lines to add](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#stopping)), call `server.close(() => void ub.close())`, then `void ub.stop()`. See the [Hono, Express, Fastify and NestJS integrations](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks). Needs Node 26 or later. Documentation: [storage](https://github.com/gridatek/unobase/blob/main/docs/features/storage.md).
