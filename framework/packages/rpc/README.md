# @unobase/rpc

`POST /rpc/<name>` calls the PostgreSQL function `public.<name>` as the user, with row-level security. A piece of a [Unobase](https://github.com/klagrida/unobase) backend: with `@unobase/core`, a backend uses only the pieces it needs.

```ts
import { createBackend } from '@unobase/core';
import { serve, unobase } from '@unobase/hono';
import { rpc } from '@unobase/rpc';
import { Hono } from 'hono';

const backend = await createBackend({ pieces: [rpc()] });
const app = new Hono();
app.use(unobase(backend));
await serve(app, backend);
```

`npx @unobase/cli new backend --with <pieces>` generates such a backend, in Hono, Express or Fastify (`--framework`). Needs Node 26 or later. Documentation: [where the logic lives](https://github.com/klagrida/unobase/blob/main/docs/architecture.md#where-the-logic-lives-sql-to-start-code-always-possible).
