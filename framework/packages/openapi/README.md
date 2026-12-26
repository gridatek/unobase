# @unobase/openapi

The API's OpenAPI document (`/api/openapi.json`, `/api/docs` in dev mode), built from the exposed SQL functions. A feature of a [Unobase](https://github.com/gridatek/unobase) backend: with `@unobase/core`, a backend uses only the features it needs. Needs the rpc feature.

```ts
import { serve } from '@hono/node-server';
import { mountUnobase } from '@unobase/hono';
import { auth } from '@unobase/auth';
import { openapi } from '@unobase/openapi';
import { rpc } from '@unobase/rpc';
import { Hono } from 'hono';

const app = new Hono();
const ub = await mountUnobase(app, {
  features: [auth(), rpc(), openapi()],
});
await ub.start();
const server = serve({ fetch: app.fetch, port: ub.config.port });
```

Needs Node 26 or later. Documentation: [OpenAPI](https://github.com/gridatek/unobase/blob/main/docs/database/openapi.md).
