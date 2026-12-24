# @unobase/openapi

The API's OpenAPI document (`/api/openapi.json`, `/api/docs` in dev mode), built from the exposed SQL functions and the project's own spec, and the project's TypeScript types, for its frontend and its backend (`unobase types`). The calls to the project's own routes are checked against its spec before their code runs. A feature of a [Unobase](https://github.com/gridatek/unobase) backend: with `@unobase/core`, a backend uses only the features it needs. Needs the rpc feature.

```ts
import { serve } from '@hono/node-server';
import { mountUnobase } from '@unobase/hono';
import { auth } from '@unobase/auth';
import { openapi } from '@unobase/openapi';
import { rpc } from '@unobase/rpc';
import { Hono } from 'hono';

const app = new Hono();
const unobase = await mountUnobase(app, {
  features: [auth(), rpc(), openapi()],
});
await unobase.start();
const server = serve({ fetch: app.fetch, port: unobase.config.port });
```

Needs Node 26 or later. Documentation: [OpenAPI](https://github.com/gridatek/unobase/blob/main/docs/database/openapi.md).
