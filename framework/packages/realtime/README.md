# @unobase/realtime

Events over SSE and live channels over WebSocket, published from SQL. A piece of a [Unobase](https://github.com/gridatek/unobase) backend: with `@unobase/core`, a backend uses only the pieces it needs.

```ts
import { resolve } from 'node:path';

import { createBackend } from '@unobase/core';
import { serve, unobase } from '@unobase/hono';
import { realtime } from '@unobase/realtime';
import { Hono } from 'hono';

const backend = await createBackend({
  config: resolve(import.meta.dirname, '../config.yaml'), // written by npx unobase backend-config
  pieces: [realtime()],
});
const app = new Hono();
app.use(unobase(backend));
await serve(app, backend);
```

Works in a Hono, Express, Fastify or NestJS backend, through its adapter (`@unobase/hono`, `@unobase/express`, `@unobase/fastify`). Needs Node 26 or later. Documentation: [realtime](https://github.com/gridatek/unobase/blob/main/docs/features/realtime.md).
