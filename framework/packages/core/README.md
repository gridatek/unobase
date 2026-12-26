# @unobase/core

Unobase provides configuration, PostgreSQL access, request identity and the SQL files used by the CLI. Generate `config.yaml` with `npx unobase backend-config`. Requires Node 26 or later.

For HTTP applications, pass options directly to the [Hono, Express, Fastify or NestJS integration](https://github.com/gridatek/unobase/blob/main/docs/get-started/backend.md#frameworks). They give you `ub`, which knows who is calling in each request: a service can take `ub: Unobase`, with no web framework.

For a standalone worker, create a runtime and start its features. Each runtime owns its pool and feature instances.

```ts
import { createUnobase } from '@unobase/core';
import { jobs } from '@unobase/jobs';

const ub = await createUnobase({ features: [jobs()] });
await ub.start();
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => void ub.close());
}
```
