# @unobase/auth

Accounts and sessions (email and password, verification, password reset, roles, login providers, passkeys, two-factor), external mode and the login server, on Better Auth. A feature of a [Unobase](https://github.com/gridatek/unobase) backend: with `@unobase/core`, a backend uses only the features it needs.

```ts
import { serve } from '@hono/node-server';
import { install } from '@unobase/hono';
import { auth } from '@unobase/auth';
import { Hono } from 'hono';

const app = new Hono();
const ub = await install(app, {
  features: [auth()],
});
await ub.start();
const server = serve({ fetch: app.fetch, port: ub.backend.config.port });
```

On shutdown, call `server.close()` and `await ub.close()`. See the [Hono, Express, Fastify and NestJS integrations](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks). Needs Node 26 or later. Documentation: [authentication](https://github.com/gridatek/unobase/blob/main/docs/auth/authentication.md).
