# @unobase/rpc

`POST /api/rpc/<name>` calls the PostgreSQL function `fn.<name>` as the logged-in user; with `auth()` installed, anonymous calls get 401, unless the function's comment says `@public`. A feature of a [Unobase](https://github.com/gridatek/unobase) backend: with `@unobase/core`, a backend uses only the features it needs.

```ts
import { serve } from '@hono/node-server';
import { mountUnobase } from '@unobase/hono';
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import { Hono } from 'hono';

const app = new Hono();
const ub = await mountUnobase(app, {
  features: [auth(), rpc()],
});
await ub.start();
const server = serve({ fetch: app.fetch, port: ub.config.port });
```

In your own routes and jobs, `ub.db.fn` has the same functions, called straight in the database and typed by it ([guide](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#your-sql-functions-ubdbfn)):

```ts
const project = await ub.db.fn.create_project({ project_name: 'Website' });
```

On `SIGTERM` ([the lines to add](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#stopping)), call `server.close(() => void ub.close())`, then `void ub.stop()`. See the [Hono, Express, Fastify and NestJS integrations](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks). Needs Node 26 or later. Documentation: [where the logic lives](https://github.com/gridatek/unobase/blob/main/docs/contributing/architecture.md#where-the-logic-lives-sql-to-start-code-always-possible).
