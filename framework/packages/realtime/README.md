# @unobase/realtime

Events over SSE and live channels over WebSocket, published from SQL. A piece of a [Unobase](https://github.com/klagrida/unobase) backend: with `@unobase/core`, a backend uses only the pieces it needs.

```ts
import { createBackend } from '@unobase/core';
import { serve, unobase } from '@unobase/hono';
import { realtime } from '@unobase/realtime';
import { Hono } from 'hono';

const backend = await createBackend({ pieces: [realtime()] });
const app = new Hono();
app.use(unobase(backend));
await serve(app, backend);
```

`npx @unobase/cli new backend --with <pieces>` generates such a backend, in Hono, Express or Fastify (`--framework`). Needs Node 26 or later. Documentation: [realtime](https://github.com/klagrida/unobase/blob/main/docs/realtime.md).
