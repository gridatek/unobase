# @unobase/auth

Accounts and sessions (email and password, verification, password reset, roles, login providers, passkeys, two-factor), external mode and the login server, on Better Auth. A piece of a [Unobase](https://github.com/klagrida/unobase) backend: with `@unobase/core`, a backend uses only the pieces it needs.

```ts
import { createBackend } from '@unobase/core';
import { serve, unobase } from '@unobase/hono';
import { auth } from '@unobase/auth';
import { Hono } from 'hono';

const backend = await createBackend({ pieces: [auth()] });
const app = new Hono();
app.use(unobase(backend));
await serve(app, backend);
```

`npx @unobase/cli new backend --with <pieces>` generates such a backend, in Hono, Express or Fastify (`--framework`). Needs Node 26 or later. Documentation: [authentication](https://github.com/klagrida/unobase/blob/main/docs/authentication.md).
