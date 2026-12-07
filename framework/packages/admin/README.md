# @unobase/admin

The admin API for the admin frontend: dev mode only, from this machine only. A piece of a [Unobase](https://github.com/klagrida/unobase) backend: with `@unobase/core`, a backend uses only the pieces it needs.

```ts
import { createBackend } from '@unobase/core';
import { serve, unobase } from '@unobase/hono';
import { admin } from '@unobase/admin';
import { Hono } from 'hono';

const backend = await createBackend({ pieces: [admin()] });
const app = new Hono();
app.use(unobase(backend));
await serve(app, backend);
```

`npx @unobase/cli new backend --with <pieces>` generates such a backend, in Hono, Express or Fastify (`--framework`). Needs Node 26 or later. Documentation: [the admin](https://github.com/klagrida/unobase/blob/main/docs/admin.md).
