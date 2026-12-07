# @unobase/storage

`/storage`: files on local disk or S3, their rights in SQL. A piece of a [Unobase](https://github.com/klagrida/unobase) backend: with `@unobase/core`, a backend uses only the pieces it needs.

```ts
import { createBackend } from '@unobase/core';
import { serve, unobase } from '@unobase/hono';
import { storage } from '@unobase/storage';
import { Hono } from 'hono';

const backend = await createBackend({ pieces: [storage()] });
const app = new Hono();
app.use(unobase(backend));
await serve(app, backend);
```

`npx @unobase/cli new backend --with <pieces>` generates such a backend, in Hono, Express or Fastify (`--framework`). Needs Node 26 or later. Documentation: [storage](https://github.com/klagrida/unobase/blob/main/docs/storage.md).
