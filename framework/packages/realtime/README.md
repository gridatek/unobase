# @unobase/realtime

Events over SSE and live channels over WebSocket, published from SQL. A feature of a [Unobase](https://github.com/gridatek/unobase) backend: with `@unobase/core`, a backend uses only the features it needs.

```ts
import { createServer } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import { mountUnobase } from '@unobase/hono';
import { auth } from '@unobase/auth';
import { realtime } from '@unobase/realtime';
import { Hono } from 'hono';

const app = new Hono();
const unobase = await mountUnobase(app, {
  features: [auth(), realtime()],
});
const server = createServer(getRequestListener(app.fetch));
await unobase.start(server);
server.listen(unobase.config.port);
```

On `SIGTERM` ([the lines to add](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#stopping)), call `server.close(() => void unobase.close())`, then `void unobase.stop()`. See the [Hono, Express, Fastify and NestJS integrations](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks). Needs Node 26 or later. Documentation: [realtime](https://github.com/gridatek/unobase/blob/main/docs/features/realtime.md).
