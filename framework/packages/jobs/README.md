# @unobase/jobs

Background jobs and schedules of `ub.jobs`, run in SQL or by the project's handlers. A feature of a [Unobase](https://github.com/gridatek/unobase) backend: with `@unobase/core`, a backend uses only the features it needs.

```ts
import { createUnobase } from '@unobase/core';
import { jobs } from '@unobase/jobs';

const ub = await createUnobase({
  features: [
    jobs({
      // The project's code handlers, by job kind; SQL handlers are ub.job_<kind>() functions.
      handlers: {
        announce_order: async (job, ub) => {
          const [order] = await ub.db.transaction((sql) => sql`SELECT total FROM public.orders WHERE id = ${(job.payload as { id: string }).id}`);
          await fetch('https://hooks.example.com/orders', { method: 'POST', body: JSON.stringify(order), signal: job.signal });
        },
      },
    }),
  ],
});
await ub.start();
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => void ub.close());
}
```

You can also pass these features to the [Hono, Express, Fastify and NestJS integrations](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks). Needs Node 26 or later. Documentation: [jobs](https://github.com/gridatek/unobase/blob/main/docs/features/jobs.md).
