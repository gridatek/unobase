# Frontend and backend apart

Two folders and two servers: for a phone app, a game, a frontend you already have, or one on a static host. A web app whose pages and API are one Node.js app is simpler: that is the [quick start](../../README.md).

See also: [backend.md](backend.md) · [client.md](client.md) · [deployment](../deploy/README.md)

```text
my-app/
  backend/       the API
  frontend/      the app
  unobase/       your SQL and the settings
```

First, in your repository, make the `unobase/` folder and its function `hello`: steps [2](../../README.md#2-its-unobase-folder) and [3](../../README.md#3-a-sql-function) of the quick start.

## The backend

Next to `unobase/`, with the features you need:

```bash
npm pkg set type=module   # the code uses import
npm install @unobase/core @unobase/auth @unobase/rpc @unobase/hono hono @hono/node-server
```

```ts
// backend/src/main.ts
import { serve } from '@hono/node-server';
import { auth } from '@unobase/auth';
import { mountUnobase, unobaseErrorHandler, unobaseNotFoundHandler } from '@unobase/hono';
import { rpc } from '@unobase/rpc';
import { Hono } from 'hono';

const app = new Hono();
const ub = await mountUnobase(app, { features: [auth(), rpc()] });
app.onError(unobaseErrorHandler(ub));
app.notFound(unobaseNotFoundHandler());
app.get('/api/hello', (c) => c.json({ hello: ub.getCurrentUserOrThrow().email }));

await ub.start();
const { port } = ub.config;
const server = serve({ fetch: app.fetch, port }, () => console.log(`Backend: http://localhost:${port}/api`));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    server.close(() => void ub.close()); // the requests in progress are answered, then the database closes
    void ub.stop();
  });
}
```

In the settings, two [apps](configuration.md#the-apps) in place of the one `unobase init` wrote:

```yaml
# unobase/unobase.yaml
apps:
  web:
    type: frontend
    url: https://my-app.example.com       # yours
    config-dir: ../frontend/public        # where unobase frontend-config writes its config.json
  api:
    type: backend
    url: https://my-app.example.com       # the same: the frontend's host forwards /api
    port: ${PORT:3000}
    max-body-size-kb: 1024
    function-timeout-seconds: 30
    config-dir: ../backend                # where unobase backend-config writes its config.yaml
```

```yaml
# unobase/unobase-local.yaml
apps:
  web:
    url: http://localhost:10100
  api:
    url: http://localhost:10100           # the same: the frontend's dev server forwards /api
    port: 10101
```

Dev mode, for your machine only, and what stays out of Git:

```ini
# backend/.env
UB_DEV_MODE=true
```

```ini
# .gitignore
node_modules/
backend/.env
backend/config.yaml
frontend/public/config.json
```

```bash
cd unobase
npx unobase backend-config      # writes backend/config.yaml: the settings the backend reads
cd ..
node --env-file=backend/.env --watch backend/src/main.ts    # in its own terminal; Node runs TypeScript as it is
```

The backend never reads `unobase.yaml`: after changing it, run `npx unobase backend-config` again and restart the backend (`--env <name>`: a deployment's settings, in the same file). Node reads the `.env`, not Unobase: [set the variables as you like](configuration.md#variables-name), on your machine and in a deployment.

## The frontend

Here with Vite. With Angular or anything else, only [the dev server](client.md#the-dev-server-its-port-and-its-proxy) differs:

```bash
npm create vite@latest frontend -- --template vanilla-ts --no-interactive
cd frontend
npm install @unobase/client better-auth
```

```ts
// frontend/vite.config.ts
import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    port: 10100, // apps.web.url, in unobase/unobase-local.yaml
    proxy: { '/api': { target: 'http://localhost:10101', ws: true } }, // apps.api.port
  },
});
```

The backend's address, written for the frontend in its `config-dir`:

```bash
cd ../unobase
npx unobase frontend-config     # writes frontend/public/config.json
cd ../frontend
```

```ts
// frontend/src/main.ts
import { createClient, loadConfig } from '@unobase/client';
import { createAuthClient } from 'better-auth/client';

const { backendUrl, storageUrl } = await loadConfig(); // config.json, next to index.html
const client = createClient({ backendUrl, storageUrl });
const authClient = createAuthClient(client.authOptions); // accounts and logins: Better Auth's own client

const me = { email: 'me@example.com', password: 'a-long-password' };
const { error } = await authClient.signIn.email(me);
if (error) await authClient.signUp.email({ ...me, name: 'Me' }); // the first time
document.body.append(await client.rpc('hello', { name: 'Ada' }));
```

```bash
npm run dev
```

Open **http://localhost:10100**: `Hello Ada`.

A phone app or a game has no page to serve: it gives its backend's address, `createClient({ backendUrl: 'https://api.example.com' })`, and has [a token in place of the cookie](client.md#session-cookie-or-token).

## Your first table

[Its table and its functions](first-table.md#the-table) are the same. Then the types, for the frontend:

```bash
npx unobase types --out ../frontend/src/types.ts
cd ..
```

```ts
// frontend/src/main.ts
import { createClient, loadConfig } from '@unobase/client';
import { createAuthClient } from 'better-auth/client';
import type { Database } from './types';

const { backendUrl, storageUrl } = await loadConfig();
const client = createClient<Database>({ backendUrl, storageUrl });
const authClient = createAuthClient(client.authOptions);

const me = { email: 'me@example.com', password: 'a-long-password' };
const { error } = await authClient.signIn.email(me);
if (error) await authClient.signUp.email({ ...me, name: 'Me' });

await client.rpc('create_note', { text: 'My first note' });
for (const note of await client.rpc('list_my_notes')) {
  const line = document.createElement('p');
  line.textContent = `${new Date(note.created_at).toLocaleString()}: ${note.text}`;
  document.body.append(line);
}
```

Open the page again: your note, with its date. A wrong name or argument is now an error in your editor, and in the build:

```bash
cd frontend
npm run build
cd ..
```

After each change of the SQL: `npx unobase migrate`, then `npx unobase types`. Write `types.out` in `unobase.yaml` to leave `--out` out ([types.md](../database/types.md)).

## Deploying them

Each on its own host: the [guides](../deploy/README.md#guides) follow this project, the frontend on Cloudflare and the backend on a server of yours, on one address.
