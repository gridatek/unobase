# @unobase/realtime

Channels: an app gets what your backend and the others send, and sees who is there, over one WebSocket. A feature of a [Unobase](https://github.com/gridatek/unobase) backend: with `@unobase/core`, a backend uses only the features it needs.

```ts
import { createServer } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import { mountUnobase } from '@unobase/hono';
import { auth } from '@unobase/auth';
import { realtime } from '@unobase/realtime';
import { Hono } from 'hono';

const app = new Hono();
const ub = await mountUnobase(app, {
  features: [
    auth(),
    // Who may join a channel. Or in SQL: the function ub.realtime_authorize.
    realtime({ authorize: (channel, ub) => channel === 'agents' && ub.hasRole('agent') }),
  ],
});
const server = createServer(getRequestListener(app.fetch));
await ub.start(server);
server.listen(ub.config.port);
```

On `SIGTERM` ([the lines to add](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#stopping)), call `server.close(() => void ub.close())`, then `void ub.stop()`. See the [Hono, Express, Fastify and NestJS integrations](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks). Needs Node 26 or later. Documentation: [realtime](https://github.com/gridatek/unobase/blob/main/docs/features/realtime.md).
