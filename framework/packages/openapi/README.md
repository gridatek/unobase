# @unobase/openapi

The API's OpenAPI document (`/openapi.json`, `/docs` in dev mode), built from the exposed SQL functions and the project's own spec, and the project's TypeScript types, for its frontend and its backend (`unobase types`). The calls to the project's own routes are checked against its spec before their code runs. A feature of a [Unobase](https://github.com/gridatek/unobase) backend: with `@unobase/core`, a backend uses only the features it needs. Needs the rpc feature.

```ts
import { createBackend } from '@unobase/core';
import { serve, unobase } from '@unobase/hono';
import { openapi } from '@unobase/openapi';
import { rpc } from '@unobase/rpc';
import { Hono } from 'hono';

const backend = await createBackend({
  features: [rpc(), openapi()],
});
const app = new Hono();
app.use(unobase(backend));
await serve(app, backend);
```

Needs Node 26 or later. Documentation: [OpenAPI](https://github.com/gridatek/unobase/blob/main/docs/database/openapi.md).
