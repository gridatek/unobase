# @unobase/admin

The admin of a project: the admin frontend at `/admin/` (its build is in this package) and its API at `/admin/api/`, for a logged-in user with the `admin` role; in dev mode on the developer's machine (the `local` environment, from this machine, not through a proxy), without logging in. With the auth feature; `admin({ page: false })` for the API only. Or run it apart from your backend: `npx unobase admin`. A feature of a [Unobase](https://github.com/gridatek/unobase) backend: with `@unobase/core`, a backend uses only the features it needs.

```ts
import { createBackend } from '@unobase/core';
import { serve, unobase } from '@unobase/hono';
import { admin } from '@unobase/admin';
import { auth } from '@unobase/auth';
import { Hono } from 'hono';

const backend = await createBackend({
  features: [auth(), admin()],
});
const app = new Hono();
app.use(unobase(backend));
await serve(app, backend);
```

Works in a Hono, Express, Fastify or NestJS backend, through its adapter (`@unobase/hono`, `@unobase/express`, `@unobase/fastify`). Needs Node 26 or later. Documentation: [the admin](https://github.com/gridatek/unobase/blob/main/docs/features/admin.md).
