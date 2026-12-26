# @unobase/auth

Accounts and sessions (email and password, verification, password reset, roles, login providers, passkeys, two-factor), external mode and the login server, on Better Auth. A feature of a [Unobase](https://github.com/gridatek/unobase) backend: with `@unobase/core`, a backend uses only the features it needs.

```ts
import { serve } from '@hono/node-server';
import { mountUnobase } from '@unobase/hono';
import { auth } from '@unobase/auth';
import { Hono } from 'hono';

const app = new Hono();
const unobase = await mountUnobase(app, {
  features: [auth()],
});
await unobase.start();
const server = serve({ fetch: app.fetch, port: unobase.config.port });
```

[Better Auth's plugins](https://github.com/gridatek/unobase/blob/main/docs/auth/plugins.md) (organizations, usernames, API keys…): `auth({ plugins: [organization()] })`.

Customize verification, password reset and other account emails with [templates in `unobase.yaml`](https://github.com/gridatek/unobase/blob/main/docs/features/email.md#authentication-email-templates).

On `SIGTERM` ([the lines to add](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#stopping)), call `server.close(() => void unobase.close())`, then `void unobase.stop()`. See the [Hono, Express, Fastify and NestJS integrations](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks). Needs Node 26 or later. Documentation: [authentication](https://github.com/gridatek/unobase/blob/main/docs/auth/authentication.md).
