# @unobase/realtime

Events over SSE and live channels over WebSocket, published from SQL. A feature of a [Unobase](https://github.com/gridatek/unobase) backend: with `@unobase/core`, a backend uses only the features it needs.

```ts
import { createServer } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import { install } from '@unobase/hono';
import { auth } from '@unobase/auth';
import { realtime } from '@unobase/realtime';
import { Hono } from 'hono';

const app = new Hono();
const ub = await install(app, {
  features: [auth(), realtime()],
});
const server = createServer(getRequestListener(app.fetch));
await ub.start(server);
server.listen(ub.backend.config.port);
```

On shutdown, call `server.close()` and `await ub.close()`. See the [Hono, Express, Fastify and NestJS integrations](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks). Needs Node 26 or later. Documentation: [realtime](https://github.com/gridatek/unobase/blob/main/docs/features/realtime.md).
