# @unobase/rpc

`POST /rpc/<name>` calls the PostgreSQL function `public.<name>` as the logged-in user; without a login it answers 401, unless the function's comment says `@public`. A feature of a [Unobase](https://github.com/gridatek/unobase) backend: with `@unobase/core`, a backend uses only the features it needs.

```ts
import { createBackend } from '@unobase/core';
import { serve, unobase } from '@unobase/hono';
import { rpc } from '@unobase/rpc';
import { Hono } from 'hono';

const backend = await createBackend({
  features: [rpc()],
});
const app = new Hono();
app.use(unobase(backend));
await serve(app, backend);
```

Works in a Hono, Express, Fastify or NestJS backend, through its adapter (`@unobase/hono`, `@unobase/express`, `@unobase/fastify`). Needs Node 26 or later. Documentation: [where the logic lives](https://github.com/gridatek/unobase/blob/main/docs/contributing/architecture.md#where-the-logic-lives-sql-to-start-code-always-possible).
