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
  pieces: [
    jobs({
      // The project's code handlers, by job kind; SQL handlers are protected.job_<kind>() functions.
      handlers: {
        announce_order: async (job) => {
          const [order] = await job.db((sql) => sql`SELECT total FROM protected.orders WHERE id = ${(job.payload as { id: string }).id}`);
          await fetch('https://hooks.example.com/orders', { method: 'POST', body: JSON.stringify(order) });
        },
      },
    }),
  ],
});
const app = new Hono();
app.use(unobase(backend));
await serve(app, backend);
```

Works in a Hono, Express, Fastify or NestJS backend, through its adapter (`@unobase/hono`, `@unobase/express`, `@unobase/fastify`). Needs Node 26 or later. Documentation: [jobs](https://github.com/gridatek/unobase/blob/main/docs/features/jobs.md).
