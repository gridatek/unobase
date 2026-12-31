# @unobase/admin

The admin API of a project, at `/api/admin/`: its users and their roles, jobs, emails, schedules and files, for a logged-in user with the `admin` role, and the rows of its tables, for one with the `read_tables` role too. With the auth feature, Better Auth's admin endpoints too (`/api/auth/admin/*`). Routes only: the pages are your app's, or those of the [dashboard to copy](https://github.com/gridatek/unobase/tree/main/projects/dashboard). A feature of a [Unobase](https://github.com/gridatek/unobase) backend: with `@unobase/core`, a backend uses only the features it needs.

```ts
import { serve } from '@hono/node-server';
import { mountUnobase } from '@unobase/hono';
import { admin } from '@unobase/admin';
import { auth } from '@unobase/auth';
import { Hono } from 'hono';

const app = new Hono();
const ub = await mountUnobase(app, {
  features: [auth(), admin()],
});
await ub.start();
const server = serve({ fetch: app.fetch, port: ub.config.port });
```

On `SIGTERM` ([the lines to add](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#stopping)), call `server.close(() => void ub.close())`, then `void ub.stop()`. See the [Hono, Express, Fastify and NestJS integrations](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks). Needs Node 26 or later. Documentation: [the admin](https://github.com/gridatek/unobase/blob/main/docs/features/admin.md).
