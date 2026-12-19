# @unobase/testing

The framework's test helpers, for the tests of its own packages and apps. **Never published** (`private`, and not in
`tools/stage-packages.ts`): a project's backend doesn't use it.

- **`startDatabase()`** (`src/database.ts`): a real PostgreSQL (Testcontainers), migrated by the real Flyway image as
  the Compose migrate services do: the framework's SQL (`@unobase/core`'s `sql/`), then the demo project's `unobase/db/`. Needs
  Docker.
- **`start()`** (`src/server.ts`): a backend with every feature (or the ones given), served by `@unobase/hono`.
- **`frameworkTests()`** (`src/frameworks.ts`): the scenario every framework adapter runs (Hono, Express, Fastify,
  NestJS).

```ts
import { start, startDatabase } from '@unobase/testing';
```

See [docs/contributing/development-and-testing.md](../../../docs/contributing/development-and-testing.md).
