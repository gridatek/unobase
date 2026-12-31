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

**One Node.js app:** its pages, rendered on the server, and its API, on one address. One folder to deploy. Here with React Router; [`projects/blog`](projects/blog) is the same in Angular. For a phone app, a game or a frontend you already have: [frontend and backend apart](docs/get-started/frontend-and-backend-apart.md).

```text
my-app/
  app/           the pages
  api/index.ts   the API: Hono with Unobase
  server.ts      the only server: /api goes to api/, the rest to the pages
  unobase/       your SQL and the settings: in Git, never deployed
  build/         what you deploy
```

You need **Node 26** or later and **Docker**. The ports are a first project's: yours are in `unobase/unobase-local.yaml`.

### 1. Your app

React Router's own starter:

```bash
npx create-react-router@latest my-app --yes
cd my-app
```

### 2. Its Unobase folder

```bash
npm install -D @unobase/cli
mkdir unobase
cd unobase                # the commands run in this folder
npx unobase init          # here: the settings (unobase.yaml), this machine's free ports, db/ for your SQL
npx unobase up            # PostgreSQL, storage and Mailpit in Docker, then the migrations
```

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
cd ..                     # back in your app
```

### 4. The API and the server

```bash
npm install @unobase/core @unobase/auth @unobase/rpc @unobase/client @unobase/hono hono @hono/node-server
```

**The API,** with the features you need, and your own routes:

```ts
// api/index.ts
import { auth } from '@unobase/auth';
import type { Unobase } from '@unobase/core';
import { mountUnobase, unobaseErrorHandler, unobaseNotFoundHandler } from '@unobase/hono';
import { rpc } from '@unobase/rpc';
import { Hono } from 'hono';

// In development, this file runs again at each change: the connections of the one before are closed.
const running = globalThis as { ub?: Unobase };
await running.ub?.close();

export const api = new Hono();
export const ub = (running.ub = await mountUnobase(api, {
  // unobase backend-config writes it: here on your machine, in the build for a deployment, where the server finds it.
  config: import.meta.env.DEV ? 'config.yaml' : undefined,
  features: [auth(), rpc()],
}));
api.onError(unobaseErrorHandler(ub));
api.notFound(unobaseNotFoundHandler());
api.get('/api/hello', (c) => c.json({ hello: ub.getCurrentUserOrThrow().email }));
await ub.start();
```

**The server.** Each page gets a client of the API, which calls it as whoever asks for the page:

```ts
// server.ts
import { createServer } from 'node:http';
import { join } from 'node:path';

import { getRequestListener } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { createClient } from '@unobase/client';
import { Hono } from 'hono';
import { createRequestHandler, RouterContextProvider } from 'react-router';

import { api, ub } from './api';
import type { Database } from './api/types';
import { apiContext } from './app/api-context';

const pages = createRequestHandler(() => import('virtual:react-router/server-build'), import.meta.env.MODE);

export const app = new Hono();
app.all('/api/*', (c) => api.fetch(c.req.raw, c.env));
if (import.meta.env.PROD) app.use(serveStatic({ root: join(import.meta.dirname, '../client') })); // the browser's files
app.all('*', async (c) => {
  // The pages call the API in this same process, with the headers of who asks for them: their session's cookie.
  const cookies: string[] = [];
  const context = new RouterContextProvider();
  const client = createClient<Database>({
    backendUrl: new URL(c.req.url).origin,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      for (const [name, value] of c.req.raw.headers) {
        if (name !== 'content-length' && !request.headers.has(name)) request.headers.set(name, value);
      }
      const answer = await api.fetch(request, c.env);
      cookies.push(...answer.headers.getSetCookie());
      return answer;
    },
  });
  context.set(apiContext, client);

  const page = await pages(c.req.raw, context);
  for (const cookie of cookies) page.headers.append('set-cookie', cookie); // after a login, or a session made longer
  page.headers.set('cache-control', 'private, no-cache'); // a page may say who is logged in
  return page;
});

if (import.meta.env.PROD) {
  const server = createServer(getRequestListener(app.fetch));
  server.listen(ub.config.port, () => console.log(`http://localhost:${ub.config.port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      server.close(() => void ub.close()); // the requests in progress are answered, then the database closes
      void ub.stop();
    });
  }
}
```

```ts
// app/api-context.ts
import type { UnobaseClient } from '@unobase/client';
import { createContext } from 'react-router';

import type { Database } from '../api/types';

/** The API, as whoever asks for the page: `context.get(apiContext)` in a page's loader or action (server.ts). */
export const apiContext = createContext<UnobaseClient<Database>>();
```

**Vite,** with `server.ts` in development too:

```ts
// vite.config.ts
import { getRequestListener } from '@hono/node-server';
import { reactRouter } from '@react-router/dev/vite';
import tailwindcss from '@tailwindcss/vite';
import { type Connect, defineConfig, type Plugin } from 'vite';

/** While you write the app too, server.ts answers. Vite only gives the browser its files. */
const server: Plugin = {
  name: 'server.ts',
  configureServer(vite) {
    process.env['UB_DEV_MODE'] = 'true'; // here only, never in a deployment
    const answer: Connect.NextHandleFunction = async (request, response, next) => {
      try {
        const { app } = (await vite.ssrLoadModule('./server.ts')) as typeof import('./server');
        await getRequestListener(app.fetch)(request, response);
      } catch (error) {
        next(error);
      }
    };
    vite.middlewares.use((request, response, next) => (request.url?.startsWith('/api/') ? answer(request, response, next) : next()));
    return () => vite.middlewares.use(answer); // after Vite's own files: the pages
  },
};

export default defineConfig(({ command }) => ({
  plugins: [server, tailwindcss(), reactRouter()],
  server: { port: 10100 }, // frontend.url, in unobase/unobase-local.yaml
  resolve: { tsconfigPaths: true },
  environments: {
    ssr: {
      build: { rollupOptions: { input: './server.ts' } },
      resolve: command === 'build' ? { noExternal: true } : {}, // the packages go in the build: it needs only Node
    },
  },
}));
```

**The settings:** change these lines, and add the ones that aren't there.

```yaml
# unobase/unobase-local.yaml
backend:
  port: 10100              # one server: the port of the page
  config-dir: ..           # this machine's config.yaml: in my-app/
```

```yaml
# unobase/unobase.yaml
backend:
  config-dir: ../build     # a deployment's: in the build
types:
  out: ../api/types.ts     # the types of your database, for the API and the pages
```

```ini
# .gitignore
node_modules/
.react-router/
build/
config.yaml
.env
```

```bash
cd unobase
npx unobase backend-config      # writes config.yaml: the settings the server reads
npx unobase types               # writes api/types.ts
cd ..
```

The server never reads `unobase.yaml`: after changing it, run `npx unobase backend-config` again and restart. [A deployment's secrets](docs/get-started/configuration.md#variables-name) are variables, set as you like.

### 5. The page

```tsx
// app/routes/home.tsx
import { apiContext } from '../api-context';
import type { Route } from './+types/home';

export const loader = ({ context }: Route.LoaderArgs) => context.get(apiContext).rpc('hello', { name: 'Ada' });

export default function Home({ loaderData }: Route.ComponentProps) {
  return <h1>{loaderData}</h1>;
}
```

```bash
npm run dev
```

Open **http://localhost:10100**: `Hello Ada`, already in the page the server sends. Next, [your first table](docs/get-started/first-table.md): a login, and each user's own notes.

### 6. One folder to deploy

Stop `npm run dev`, then:

```bash
npm run build
cp config.yaml build/           # this machine's settings, to try it here
npm pkg set "scripts.start=node build/server/index.js"
npm start
```

The same address, from `build/` alone: the pages, the API and their packages. [How to deploy it](docs/deploy/README.md#one-folder-the-pages-and-the-api-together).

### Your own stack

The [backend guide](docs/get-started/backend.md) has the API in Express, Fastify and NestJS, and every feature: storage, realtime, jobs, email, OpenAPI, admin.

Already have a server? [Use native startup](docs/get-started/backend.md#native-startup) with Hono or Express, register the Fastify plugin, or [inject the request database in NestJS](docs/get-started/backend.md#nestjs). Your app controls listening and shutdown.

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
