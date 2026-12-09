# @unobase/jobs

Background jobs and schedules of `ub_jobs`, run in SQL or by the project's handlers. A piece of a [Unobase](https://github.com/gridatek/unobase) backend: with `@unobase/core`, a backend uses only the pieces it needs.

```ts
import { resolve } from 'node:path';

import { createBackend } from '@unobase/core';
import { serve, unobase } from '@unobase/hono';
import { jobs } from '@unobase/jobs';
import { Hono } from 'hono';

const backend = await createBackend({
  config: resolve(import.meta.dirname, '../config.yaml'), // written by npx unobase backend-config
  pieces: [jobs()],
});
const app = new Hono();
app.use(unobase(backend));
await serve(app, backend);
```

Works in a Hono, Express, Fastify or NestJS backend, through its adapter (`@unobase/hono`, `@unobase/express`, `@unobase/fastify`). Needs Node 26 or later. Documentation: [jobs](https://github.com/gridatek/unobase/blob/main/docs/features/jobs.md).
