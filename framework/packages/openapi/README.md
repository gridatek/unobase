# @unobase/openapi

The API's OpenAPI document (`/openapi.json`, `/docs` in dev mode), built from the exposed SQL functions and the project's own spec, and the TypeScript types for the client (`unobase api-types`). A piece of a [Unobase](https://github.com/gridatek/unobase) backend: with `@unobase/core`, a backend uses only the pieces it needs. Needs the rpc piece.

```ts
import { resolve } from 'node:path';

import { createBackend } from '@unobase/core';
import { serve, unobase } from '@unobase/hono';
import { openapi } from '@unobase/openapi';
import { rpc } from '@unobase/rpc';
import { Hono } from 'hono';

const backend = await createBackend({
  config: resolve(import.meta.dirname, '../config.yaml'), // written by npx unobase backend-config
  pieces: [rpc(), openapi()],
});
const app = new Hono();
app.use(unobase(backend));
await serve(app, backend);
```

Needs Node 26 or later. Documentation: [OpenAPI](https://github.com/gridatek/unobase/blob/main/docs/database/openapi.md).
