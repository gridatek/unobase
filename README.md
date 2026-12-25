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
- **Realtime:** events sent from SQL to the user's browser, and live channels.
- **Background jobs and email:** enqueued from SQL in the same transaction, retried, scheduled; emails over SMTP.
- **Migrations:** your SQL files, numbered for you, applied with Flyway after the framework's own.
- **A typed client and OpenAPI:** `@unobase/client` for your frontend, TypeScript types generated from your database, Swagger UI in dev mode.
- **The admin's routes:** users and roles, jobs, emails and files of a project, for admin pages of your own ([an Angular example](projects/angular)).
- **One command for local development:** `unobase up` starts PostgreSQL, storage and a mail catcher in Docker, and migrates.

## Quick start

You need **Node 26** or later and **Docker**.

**1. Your project's Unobase folder**, in your repository:

```bash
npm install -D @unobase/cli
mkdir unobase
cd unobase                    # the commands run in this folder
npx unobase init          # here: the settings (unobase.yaml), this machine's free ports, db/ for your SQL
npx unobase up            # PostgreSQL, storage and Mailpit in Docker, then the migrations
```

**2. A SQL function:**

```bash
npx unobase new function hello      # db/functions/…_hello.sql, in unobase/
```

```sql
CREATE OR REPLACE FUNCTION fn.hello(name text)
RETURNS text
LANGUAGE sql
STABLE
AS $$
    SELECT 'Hello ' || name
$$;
```

It is for logged-in users; a function for visitors too says [`@public`](docs/get-started/backend.md#who-may-call-public) in its comment.

```bash
npx unobase migrate
```

**3. Your backend**, next to `unobase/`, with the features you need:

```bash
cd ..                     # back in your repository: the backend is next to unobase/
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
const unobase = await mountUnobase(app, { features: [auth(), rpc()] });
app.onError(unobaseErrorHandler(unobase));
app.notFound(unobaseNotFoundHandler());
app.get('/api/hello', (c) => c.json({ hello: c.var.unobase.requireUser().email }));

await unobase.start();
const server = serve({ fetch: app.fetch, port: unobase.config.port });
```

```bash
cd unobase
npx unobase backend-config      # writes backend/config.yaml: the settings the backend reads
cd ..
UB_DEV_MODE=true node --watch backend/src/main.ts    # Node runs TypeScript as it is
```

The backend never reads `unobase.yaml`: run `npx unobase backend-config` again after changing it (`--env <name>` for a deployment).

**4. Your frontend** calls it with the client. Before starting it, write its `config.json` (the backend's address) from `unobase.yaml`: uncomment `config-dir: ../frontend/public` under `frontend:` in `unobase/unobase.yaml`, then:

```bash
cd unobase
npx unobase frontend-config     # frontend/public/config.json: backendUrl from backend.url in unobase-local.yaml
cd ..
```

`backend.url` is the frontend's own address at first: its dev server forwards `/api` to the backend. Without that, set it to the backend's, `http://localhost:<backend.port>`, and write the file again. Then `npm install @unobase/client better-auth`:

```ts
import { createClient, loadConfig } from '@unobase/client';
import { createAuthClient } from 'better-auth/client';

const { backendUrl, storageUrl } = await loadConfig(); // config.json, next to index.html
const client = createClient({ backendUrl, storageUrl });
const authClient = createAuthClient(client.authOptions); // accounts and logins: Better Auth's own client
await authClient.signUp.email({ email: 'me@example.com', password: 'a-long-password', name: 'Me' });
const greeting = await client.rpc('hello', { name: 'Ada' }); // "Hello Ada"
```

The [backend guide](docs/get-started/backend.md) has the same in Express, Fastify and NestJS, and every feature: storage, realtime, jobs, email, OpenAPI, admin.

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

Your backend is a Node app and your database is PostgreSQL, so they run wherever those run. The [deployment docs](docs/deploy/README.md) cover the settings each environment needs, and have guides for hosted PostgreSQL, a backend on Oracle Cloud, a frontend on Cloudflare, files on R2 and the mail server.

## Documentation

- [CLI](docs/get-started/cli.md): `init`, `up`, `migrate`, new SQL files, `admin`, `types`, Nx and Turborepo
- [Your backend](docs/get-started/backend.md): the packages in Hono, Express, Fastify or NestJS
- [Configuration](docs/get-started/configuration.md): `unobase.yaml`, environments, secrets, ports
- [Authentication](docs/auth/authentication.md), [Storage](docs/features/storage.md), [Realtime](docs/features/realtime.md), [Background jobs](docs/features/jobs.md), [Email](docs/features/email.md), [OpenAPI](docs/database/openapi.md), [Admin](docs/features/admin.md)
- [TypeScript client](docs/get-started/client.md)
- [Migrations](docs/database/migrations.md) and [database structure](docs/database/database-structure.md)
- [How Unobase compares with Supabase](docs/get-started/supabase.md)
- [Every doc](docs/README.md), by section

## Contributing

The [repository page](docs/contributing/repository.md) shows what is where, how everything is tested in CI, and how to run the example apps locally. [unobase-tests](https://github.com/gridatek/unobase-tests) checks the published packages as a new user gets them: npm, pnpm, Yarn and Bun, each framework, Nx and Turborepo.

## License

[MIT](LICENSE)
