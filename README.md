<p align="center"><img src="docs/assets/logo.svg" width="96" height="96" alt="Unobase"></p>

<h1 align="center">Unobase</h1>

**The PostgreSQL-first backend framework for Node.js.**

Write SQL functions, get a typed API, and add authentication, storage, realtime and background jobs. Run everything inside your own application.

> **Status: 0.x, not 1.0 yet.** The features below are built and tested end to end, and the packages are on npm (`@unobase/*`), but things can still change between versions ([changelog](CHANGELOG.md)).

## What you get

- **SQL functions as an API:** a function in your database is callable at `POST /api/rpc/<name>`, as the logged-in user. It needs a login unless its comment says `@public`.
- **[Multiple environments by design](docs/get-started/configuration.md#environments)** — Share settings in `unobase.yaml` and override only what changes for local development, staging or production. Run the same migrations everywhere. Production skips all seed files.
- **Authentication:** email and password, email verification and password reset, social login (Google, GitHub, Microsoft, Apple…), passwordless codes and passkeys, two-factor, roles; or an external login server (Keycloak, or another Unobase app).
- **Storage:** private and public files, on local disk or any S3-compatible storage.
- **Realtime:** channels, where your app gets what your backend and the others send, and sees who is there.
- **Background jobs and email:** enqueued from SQL in the same transaction, retried, scheduled; emails over SMTP.
- **Migrations:** your SQL files, numbered for you, applied with Flyway after the framework's own.
- **A typed client and OpenAPI:** `@unobase/client` for your frontend, TypeScript types generated from your database, Swagger UI in dev mode.
- **The admin's routes:** users and roles, jobs, emails and files of a project, for admin pages of your own, or [a dashboard to copy](projects/dashboard), for a project and its environments.
- **One command for local development:** `unobase up` starts PostgreSQL, storage and a mail catcher in Docker, and migrates.

## Quick start

Build a **TanStack Start** app in TypeScript. TanStack Router loads the page, TanStack Query fetches its data, and Hono serves the Unobase API with Better Auth. One Node.js process handles both the server-rendered pages and `/api`.

You'll need **Node 26 or later** and **Docker**. The commands use port 10100. If `unobase init` picks another port, use the one in `unobase/unobase-local.yaml` throughout.

### 1. Your app

```bash
npx --yes @tanstack/cli@latest create my-app --blank -y --package-manager npm
cd my-app
npm install @tanstack/react-query @unobase/core @unobase/auth @unobase/rpc @unobase/client @unobase/hono hono @hono/node-server
npm pkg set "scripts.dev=vite --port 10100 --strictPort" "scripts.start=node build/server/index.js" "scripts.typecheck=tsc --noEmit"
```

### 2. Its Unobase folder

```bash
npm install -D @unobase/cli
mkdir unobase
cd unobase
npx unobase init
```

Add this top-level setting to `unobase.yaml` so your routes can use the database types.

```yaml
# unobase/unobase.yaml
types:
  out: ../src/types.ts
```

The `apps.web` settings already put `config.yaml` in the project root for development and in `build/` for deployment. If you installed CLI 0.16 and see `backend` instead, set `backend.config-dir` to `../build` in `unobase.yaml`. In `unobase-local.yaml`, add `config-dir: ..` under `backend` and change its `port` to the port in `frontend.url` (10100 here).

Add these lines to the app's `.gitignore` to keep generated settings and builds out of Git.

```ini
# .gitignore
/config.yaml
/translations/
/build/
```

From `unobase/`, start PostgreSQL, storage and Mailpit in Docker and write the local settings.

```bash
npx unobase up
npx unobase backend-config
```

Run `npx unobase backend-config` again and restart the server whenever you change the settings.

### 3. A SQL function

```bash
npx unobase new function hello      # makes the file: write this in it
```

```sql
-- unobase/db/functions/R__2_010_hello.sql
CREATE OR REPLACE FUNCTION fn.hello(name text)
RETURNS text
LANGUAGE sql
STABLE
AS $$
    SELECT 'Hello ' || name
$$;

COMMENT ON FUNCTION fn.hello(text) IS E'Says hello.\n@public';
```

[`@public`](docs/get-started/backend.md#who-may-call-public) opens it to visitors. Without it, a function is for logged-in users.

```bash
npx unobase migrate
npx unobase types         # writes src/types.ts
cd ..                     # back in your app
```
### 4. The API and the server

Create the API in a server-only module. During development, close the previous database connections when Vite reloads the module.

```ts
// src/api.server.ts
import { appendResponseHeader, getRequest } from '@tanstack/react-start/server';
import { auth } from '@unobase/auth';
import { createClient } from '@unobase/client';
import type { Unobase } from '@unobase/core';
import { mountUnobase, unobaseErrorHandler, unobaseNotFoundHandler } from '@unobase/hono';
import { rpc } from '@unobase/rpc';
import { Hono } from 'hono';
import type { Database } from './types';

const running = globalThis as { ub?: Unobase };
await running.ub?.close();

export const api = new Hono();
export const ub = (running.ub = await mountUnobase(api, {
  config: import.meta.env.DEV ? 'config.yaml' : undefined,
  features: [auth(), rpc()],
}));
api.onError(unobaseErrorHandler(ub));
api.notFound(unobaseNotFoundHandler());
await ub.start();

// A loader can call Hono directly with the visitor's session.
export function clientForPage() {
  const page = getRequest();
  return createClient<Database>({
    backendUrl: new URL(page.url).origin,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      for (const name of ['cookie', 'authorization']) {
        const value = page.headers.get(name);
        if (value) request.headers.set(name, value);
      }
      const response = await api.fetch(request);
      for (const cookie of response.headers.getSetCookie()) appendResponseHeader('set-cookie', cookie);
      return response;
    },
  });
}
```

TanStack Start uses `src/server.ts` as its server entry. Vite listens in development. The built app listens on the port in `config.yaml`.

```ts
// src/server.ts
import { createServer } from 'node:http';
import { join } from 'node:path';

import { getRequestListener } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import pages from '@tanstack/react-start/server-entry';

import { api, ub } from './api.server';

const app = new Hono();
app.all('/api/*', (c) => api.fetch(c.req.raw, c.env));
// In development, Vite listens and has the browser's files (vite.config.ts).
if (import.meta.env.PROD) app.use(serveStatic({ root: join(import.meta.dirname, '../client') }));
app.all('*', async (c) => {
  const page = await pages.fetch(c.req.raw);
  page.headers.set('cache-control', 'private, no-cache'); // it says who is logged in
  return page;
});

export default app;

if (import.meta.env.PROD) {
  const server = createServer(getRequestListener(app.fetch));
  server.listen(ub.config.port, () => ub.log(`listening on port ${ub.config.port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      // The requests in progress are answered, then the database closes.
      server.close(() => void ub.close());
      void ub.stop();
    });
  }
}
```

Replace `vite.config.ts` to bundle the server and its dependencies into `build/`.

```ts
// vite.config.ts
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig(({ command }) => {
  if (command === 'serve') process.env.UB_DEV_MODE = 'true';
  return {
    plugins: [tanstackStart(), react()],
    build: { outDir: 'build' },
    environments: {
      ssr: {
        build: { rolldownOptions: { output: { entryFileNames: 'index.js' } } },
        resolve: command === 'build' ? { noExternal: true } : {},
      },
    },
  };
});
```

### 5. The page

Create a typed client for both parts of the app. A browser navigation calls `/api` on the same origin. On the first request, the server calls the API in process.

```ts
// src/data.ts
import { createIsomorphicFn } from '@tanstack/react-start';
import { createClient } from '@unobase/client';
import type { Database } from './types';

export const getClient = createIsomorphicFn()
  .server(async () => (await import('./api.server')).clientForPage())
  .client(async () => createClient<Database>());
```

Replace the starter's root route so TanStack Router knows the type of the query cache.

```tsx
// src/routes/__root.tsx
import type { QueryClient } from '@tanstack/react-query';
import { createRootRouteWithContext, HeadContent, Scripts } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import styles from '../styles.css?url';

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({ links: [{ rel: 'stylesheet', href: styles }] }),
  shellComponent: Document,
});

function Document({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}
```

Replace `src/router.tsx` so each server request gets its own query cache.

```tsx
// src/router.tsx
import { QueryClient } from '@tanstack/react-query';
import { createRouter } from '@tanstack/react-router';

import { routeTree } from './routeTree.gen';

export function getRouter() {
  // A fresh cache per server request keeps each visitor's data private.
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return createRouter({ routeTree, context: { queryClient }, scrollRestoration: true });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
```

Replace the home page with a call to your SQL function.

```tsx
// src/routes/index.tsx
import { createFileRoute } from '@tanstack/react-router';
import { getClient } from '../data';

export const Route = createFileRoute('/')({
  loader: ({ context }) => context.queryClient.fetchQuery({
    queryKey: ['hello', 'Ada'],
    queryFn: async () => (await getClient()).rpc('hello', { name: 'Ada' }),
  }),
  component: Home,
});

function Home() {
  return <h1>{Route.useLoaderData()}</h1>;
}
```

```bash
npm run dev
```

Open **http://localhost:10100**. The HTML already contains `Hello Ada`. Continue with [your first table](docs/get-started/first-table.md) to add login and private notes, or explore the [complete blog](projects/blog-react).

### 6. One folder to deploy

Stop the development server and try the build with your local settings.

```bash
npm run typecheck
npm run build
cp config.yaml build/
npm start
```

The same address now runs from `build/` alone. Follow the [deployment guide](docs/deploy/README.md#one-folder-the-pages-and-the-api-together) to generate production settings and migrate the database.

## In a monorepo

npm, pnpm, Yarn and Bun all work. In a monorepo, each project gets its own `unobase/` folder and its own ports.

- **Nx:** the `@unobase/nx` plugin makes each `unobase/` folder an Nx project with the commands as targets.

  ```bash
  npx nx add @unobase/nx
  npx nx g @unobase/nx:project apps/shop/unobase     # makes apps/shop/unobase/, runs unobase init in it
  npx nx run shop-unobase:up
  ```

- **Turborepo:** add the commands as scripts and tasks ([how](docs/get-started/cli.md#turborepo)), then `npx turbo run unobase:up --filter=shop`.

## Deploying

Your app is a Node.js server and your database is PostgreSQL, so they run wherever those run: [one folder to copy](docs/deploy/README.md#one-folder-the-pages-and-the-api-together). The [deployment docs](docs/deploy/README.md) cover the settings each environment needs, and have guides for a frontend and a backend apart, which CI follows word for word: hosted PostgreSQL, a backend on Oracle Cloud, a frontend on Cloudflare, files on R2 and the mail server.

## Documentation

- [Your first table](docs/get-started/first-table.md): after the quick start
- [Frontend and backend apart](docs/get-started/frontend-and-backend-apart.md): for a phone app, a game or a frontend you already have
- [CLI](docs/get-started/cli.md): `init`, `up`, `migrate`, new SQL files, `types`, your AI assistant, Nx and Turborepo
- [Your backend](docs/get-started/backend.md): the packages in Hono, Express, Fastify or NestJS
- [Configuration](docs/get-started/configuration.md): `unobase.yaml`, environments, secrets, ports
- [Authentication](docs/auth/authentication.md), [Storage](docs/features/storage.md), [Realtime](docs/features/realtime.md), [Background jobs](docs/features/jobs.md), [Email](docs/features/email.md), [OpenAPI](docs/database/openapi.md), [Admin](docs/features/admin.md)
- [TypeScript client](docs/get-started/client.md)
- [Migrations](docs/database/migrations.md) and [database structure](docs/database/database-structure.md)
- [Dates and time zones](docs/database/dates.md)
- [How Unobase compares with Supabase](docs/get-started/supabase.md)
- [Every doc](docs/README.md), by section

## Contributing

The [repository page](docs/contributing/repository.md) shows what is where, how everything is tested in CI, and how to run the example apps locally. [unobase-tests](https://github.com/gridatek/unobase-tests) checks the published packages as a new user gets them: npm, pnpm, Yarn and Bun, each framework, Nx and Turborepo.

## License

[MIT](LICENSE)
