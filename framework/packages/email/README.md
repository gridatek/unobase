# @unobase/email

Sends the emails enqueued by `ub_email.send()` in SQL, as jobs (SMTP, or the log). A feature of a [Unobase](https://github.com/gridatek/unobase) backend: with `@unobase/core`, a backend uses only the features it needs. Needs the jobs feature.

```ts
import { createUnobase } from '@unobase/core';
import { email } from '@unobase/email';
import { jobs } from '@unobase/jobs';

const unobase = await createUnobase({
  features: [jobs(), email()],
});
await unobase.start();
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => void unobase.close());
}
```

You can also pass these features to the [Hono, Express, Fastify and NestJS integrations](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks). Needs Node 26 or later. Documentation: [email](https://github.com/gridatek/unobase/blob/main/docs/features/email.md).
