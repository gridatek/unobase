# @unobase/server

The [Unobase](https://github.com/klagrida/unobase) backend for Node: PostgreSQL functions exposed as an API, authentication (email and password, email verification, password reset, roles), storage, realtime, background jobs and email, over a database migrated with Flyway.

Every piece of the backend in one package: `@unobase/core` and its pieces (`@unobase/auth`, `rpc`, `storage`, `realtime`, `jobs`, `email`, `openapi`, `admin`), assembled. A backend that needs only some of them uses those packages instead.

Start a project with the `unobase` command (it generates a backend with the pieces):

```bash
npx @unobase/cli create my-app
cd my-app && npm install && npx unobase dev
```

Or use it in your own `main.ts`:

```ts
import { requireUser, start } from '@unobase/server';

await start({
  configure: (app) => {
    app.get('/custom/hello', (c) => c.json({ hello: requireUser(c).email }));
  },
});
```

Needs Node 26 or later. Documentation: [the Node backend](https://github.com/klagrida/unobase/blob/main/docs/backend.md), [configuration](https://github.com/klagrida/unobase/blob/main/docs/configuration.md).
