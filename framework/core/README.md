# @unobase/core

What every [Unobase](https://github.com/klagrida/unobase) backend needs: settings, the database (run as the user, so row-level security applies), errors, the user of a request, CORS, the startup check of migrations, and `start()` with the pieces the backend uses, each a package of its own: `@unobase/auth`, `rpc`, `storage`, `realtime`, `jobs`, `email`, `openapi`, `admin`. The framework's SQL comes with it (`sql/`).

```ts
import { requireUser, start } from '@unobase/core';
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';

await start({
  pieces: [auth(), rpc()],
  configure: (app) => {
    app.get('/custom/hello', (c) => c.json({ hello: requireUser(c).email }));
  },
});
```

`npx @unobase/cli create my-app` (or `new backend --with <pieces>` in a project) generates such a backend. `@unobase/server` has every piece. Needs Node 26 or later. Documentation: [the backend](https://github.com/klagrida/unobase/blob/main/docs/backend.md), [configuration](https://github.com/klagrida/unobase/blob/main/docs/configuration.md).
