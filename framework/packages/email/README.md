# @unobase/email

Sends the emails enqueued by `ub_email.send()` in SQL, as jobs (SMTP, or the log). A piece of a [Unobase](https://github.com/gridatek/unobase) backend: with `@unobase/core`, a backend uses only the pieces it needs. Needs the jobs piece.

```ts
import { resolve } from 'node:path';

import { createBackend } from '@unobase/core';
import { serve, unobase } from '@unobase/hono';
import { email } from '@unobase/email';
import { jobs } from '@unobase/jobs';
import { Hono } from 'hono';

const backend = await createBackend({
  config: resolve(import.meta.dirname, '../config.yaml'), // written by npx unobase backend-config
  pieces: [jobs(), email()],
});
const app = new Hono();
app.use(unobase(backend));
await serve(app, backend);
```

Works in a Hono, Express, Fastify or NestJS backend, through its adapter (`@unobase/hono`, `@unobase/express`, `@unobase/fastify`). Needs Node 26 or later. Documentation: [email](https://github.com/gridatek/unobase/blob/main/docs/features/email.md).
