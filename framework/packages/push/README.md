# @unobase/push

Sends the notifications of `ub.send_push()` in SQL to the users' browsers and phones, as jobs (Web Push). A feature of a [Unobase](https://github.com/gridatek/unobase) backend: with `@unobase/core`, a backend uses only the features it needs. Needs the auth and jobs features.

```ts
import { auth } from '@unobase/auth';
import { createUnobase } from '@unobase/core';
import { jobs } from '@unobase/jobs';
import { push } from '@unobase/push';

const ub = await createUnobase({
  features: [auth(), jobs(), push()],
});
await ub.start();
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => void ub.close());
}
```

It needs keys, from `npx web-push generate-vapid-keys`, and a service worker in your app: the [guide](https://github.com/gridatek/unobase/blob/main/docs/features/push.md) has both.

You can also pass these features to the [Hono, Express, Fastify and NestJS integrations](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks). Needs Node 26 or later.
