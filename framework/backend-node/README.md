# @unobase/server

The [Unobase](https://github.com/klagrida/unobase) backend for Node: PostgreSQL functions exposed as an API, authentication (email and password, email verification, password reset, roles), storage, realtime, background jobs and email, over a database migrated with Flyway.

Start a project with the `unobase` command, which sets this up:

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

Needs Node 26 or later. Documentation: [the Node backend](https://github.com/klagrida/unobase/blob/main/docs/backend-node.md), [configuration](https://github.com/klagrida/unobase/blob/main/docs/configuration.md).
