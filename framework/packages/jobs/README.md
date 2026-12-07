# @unobase/jobs

Background jobs and schedules of `ub_jobs`, run in SQL or by the project's handlers. A piece of a [Unobase](https://github.com/klagrida/unobase) backend: with `@unobase/core`, a backend uses only the pieces it needs.

```ts
import { createBackend } from '@unobase/core';
import { serve, unobase } from '@unobase/hono';
import { jobs } from '@unobase/jobs';
import { Hono } from 'hono';

const backend = await createBackend({ pieces: [jobs()] });
const app = new Hono();
app.use(unobase(backend));
await serve(app, backend);
```

`npx @unobase/cli new backend --with <pieces>` generates such a backend, in Hono, Express or Fastify (`--framework`). Needs Node 26 or later. Documentation: [jobs](https://github.com/klagrida/unobase/blob/main/docs/jobs.md).
