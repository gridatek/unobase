# Backend

> Status: built. Code: `framework/packages/core` and the features (`framework/packages/auth`, `rpc`, `storage`, `realtime`, `jobs`, `email`, `openapi`, `admin`), each an npm package (`@unobase/core`, `@unobase/auth`…), published with the `unobase` command ([cli.md](cli.md#publishing)); a project's backend is the builder's, in their stack, using them ([Your backend](#your-backend)); the demo's is `projects/demo/backend`. Deployment: the [guides](../deploy/README.md).

See also: [architecture.md](../contributing/architecture.md) · [database-structure.md](../database/database-structure.md) · [migrations.md](../database/migrations.md)

`backend` is the app every request goes through (see [Access rule](../contributing/architecture.md#access-rule)). It is the only component that holds database credentials. It runs on **Node**.

## Your backend

**The backend is yours, in your stack:** the framework gives packages, never generated code. Write it in your repository, next to the project's `unobase/` ([`unobase init`](cli.md#starting-a-project)):

1. **Install** `@unobase/core`, the [features](#features) you need, and your framework's [adapter](#frameworks) with the framework:

   ```bash
   npm install @unobase/core @unobase/auth @unobase/rpc @unobase/hono hono
   ```

   Their libraries (`postgres`, `better-auth`…) are peer dependencies, whose versions are yours ([Versions](#versions)).
2. **Write `src/main.ts`:** the backend, from its `config.yaml` with its features, then your framework's app, the adapter first:

   ```ts
   import { auth } from '@unobase/auth';
   import { createBackend } from '@unobase/core';
   import { requireUser, serve, unobase } from '@unobase/hono';
   import { rpc } from '@unobase/rpc';
   import { Hono } from 'hono';

   const backend = await createBackend({
     features: [auth(), rpc()],
   });
   const app = new Hono();
   app.use(unobase(backend)); // the framework's routes (/auth, /rpc…), the user, the access rule
   app.get('/custom/hello', (c) => c.json({ hello: requireUser(c).email })); // your own routes
   await serve(app, backend);
   ```

3. **Run it**, after `unobase up`: first `npx unobase backend-config` in the Unobase folder, which writes `backend/config.yaml`, then `UB_DEV_MODE=true node --watch src/main.ts`. It listens on `backend.port`.

### Its settings: `config.yaml`

The backend never reads `unobase.yaml`: pointed at it, it stops and says to run `unobase backend-config`. The CLI reads `unobase.yaml` and writes the backend its own file, in the folder `backend.config-dir` names (`unobase init` writes `../backend`):

```yaml
backend:
  config-dir: ../backend
```

`npx unobase backend-config` (in the Unobase folder) writes `backend/config.yaml`: the environment's settings (`--env`, `local` by default) as the files write them, `${…}` kept. `createBackend` reads it by itself: the `config.yaml` one folder above the script that started the process (`backend/src/main.ts`, or a build's `backend/dist/main.js`), wherever it runs from; `createBackend({ config })` names another (a `backend.config-dir` elsewhere). It fills the `${…}` from its variables at startup, and `UB_ENV` and `UB_DEV_MODE` work as always. Write it again after changing `unobase.yaml` (in this repository, `nx serve` writes it first). Keep it out of git: it is generated. The backend doesn't check the database against `db/` at startup: `unobase migrate` keeps it current. In production, write it with `--env production` into production's own folder (`backend.config-dir` in `unobase-production.yaml`, e.g. where your image is built from), so the local `config.yaml` isn't overwritten; or write it by hand in the same shape.

- **TypeScript as it is:** Node 26 runs `.ts` files ([Technology](#technology)). A `tsconfig.json` with `"module": "nodenext"`, `"noEmit": true`, `"allowImportingTsExtensions": true` and `"erasableSyntaxOnly": true` checks what Node runs (`tsc -p tsconfig.json`); a build step of your own works too.
- **Your endpoints' spec**, `openapi.yaml`: `defaults: { 'openapi.file': resolve(import.meta.dirname, '../openapi.yaml') }` in `createBackend` (settings in code are by key, as in `unobase.yaml`: a key that isn't a setting is refused) ([Custom endpoints](#custom-endpoints)).
- **The example projects** are backends written this way (`projects/<name>/backend/src/main.ts`).

## Endpoints

`backend` serves two kinds of endpoints:

1. **Auto-exposed SQL functions (default).** Out of the box, `backend` exposes SQL functions from `unobase/db/functions/` as HTTP endpoints, with no code to write. Only functions in the **`public`** schema are exposed; every other schema is private (see [Postgres schemas](../database/database-structure.md#postgres-schemas)).
2. **Custom endpoints (optional).** The developer can add their own endpoints for anything a SQL function is not suited to (e.g. webhooks, emails, payments).

### Endpoints provided by the framework

| Endpoint | Purpose |
|---|---|
| `POST /rpc/<name>` | Call `public.<name>` — body: JSON object of named arguments, e.g. `{"project_name": "Website"}`. Other methods with `@method` ([below](#methods-method)) |
| `/auth/*` | Signup, login, logout, current user (see [authentication.md](../auth/authentication.md)) |
| `/storage/files`, `/storage/public` | Private and public files (see [storage.md](../features/storage.md)) |
| `GET /realtime/events`, `GET /realtime/socket` | Events over SSE, live channels over WebSocket (see [realtime.md](../features/realtime.md)) |
| `GET /openapi.json`, `GET /docs` | The API spec and Swagger UI, in dev mode only (see [openapi.md](../database/openapi.md)) |
| `/actuator/health` | Health check (`{"status":"UP"}`, the path and body deployment tools know from Spring Boot) |

### Names: your SQL's names are your API's

**The names in your SQL are the names in your API.** `/rpc` renames nothing; the framework's own endpoints answer in camelCase.

| | Names | Example |
|---|---|---|
| `/rpc`, your SQL functions | As your SQL writes them: the arguments, the columns | `{"project_name": "Website"}` → `{"id": …, "owner_id": …, "created_at": …}` |
| The framework's endpoints (`/auth`, `/storage`…) | camelCase | `{"id": …, "contentType": …, "createdAt": …}` |
| Your custom endpoints | As your code writes them | `c.json(rows)` answers your columns' names, as `/rpc` does |

- **One name from the table to the frontend:** a column `created_at` is `project.created_at` in the backend's queries and in the frontend, so one generated type, `ProjectRow`, serves them all ([types.md](../database/types.md)).
- **Moving a function to the backend keeps the names:** its query's rows have the same ones. One value differs: a `numeric` is a number in `/rpc`'s JSON, a string in a row ([values](../database/types.md#values-in-javascript)).

### Who may call: `@public`

**A function needs a login.** Without one, the call gets a 401 `unauthorized`, before its arguments are read or any of its SQL runs, so a function needn't check it: `ub_auth.user_id()` is the logged-in user.

A function for visitors too says so in its comment, `@public` on a line of its own:

```sql
COMMENT ON FUNCTION public.list_products() IS E'The products on sale.\n@public';
```

- **In a `@public` function**, `ub_auth.user_id()` is null for a visitor, and its SQL runs as `anon`.
- **The backend's log lists them** at startup (`without a login: [list_products]`), and the API spec says it per function.
- **To close it again, write the comment again** without `@public` (or `COMMENT ON FUNCTION … IS NULL`), and migrate. **Deleting the comment from the file closes nothing:** PostgreSQL keeps a function's comment through `CREATE OR REPLACE FUNCTION`, so the file looks private while visitors can still call the function.
- **Anything else on that line** (`@public soon`, or spaces before it) isn't the hint: the function keeps needing a login, and the backend warns at startup.
- **Roles** are the function's to check, with `ub_auth.has_role('admin')` ([roles](../auth/authentication.md#roles)); and so is whose rows it answers ([whose rows](../auth/authentication.md#whose-rows)).
- **Your own routes** follow the same rule, with `publicRoutes` instead of a comment ([below](#your-routes-publicroutes)), functions moved to code included.
- **Without the `auth` feature** nobody can log in, so no function asks for it.

#### Your routes: `publicRoutes`

**A route of your backend needs a login too:** without one, the call gets a 401 before your code runs. The routes for visitors (a webhook, a public page's data) are listed in one place:

```ts
const backend = await createBackend({
  features: [auth(), rpc()],
  publicRoutes: ['/rpc/hello', '/custom/stripe-webhook', '/custom/products/:id'],
});
```

- **As the route writes it**, `:id` included. A path no route has stops the backend at startup, and the log lists the open ones (`routes without a login: […]`).
- **Every method of the path is open.** To open only one, give the other its own path, or start it with `requireUser`.
- **Two routes for one address must both be listed:** with `/custom/products/export` not in the list, it keeps needing a login, although `/custom/products/:id` matches it. A route for every address (`app.get('*', …)`, to serve pages) answers all your `GET` routes too: a listed one stops the backend at startup, with the name of both. Your `POST` routes aren't concerned.
- **To serve a frontend too,** the simplest is a static host in front of both, on one address ([deployment](../deploy/README.md#a-same-origin-through-the-host-recommended)). From the same backend, in Hono and Express, add its files before `unobase(backend)`: `app.use(express.static('dist'))`. They are open, and an address that is no file goes on to your routes.
- **In Hono, `app.all('/shop/*', …)`** can't be told from a middleware (`app.use`): it doesn't close a listed route it matches. Start it with `requireUser`, or write `app.get`, `app.post`…
- **Only your routes.** The framework's paths (`/auth`, `/storage`…) can't be listed; a SQL function says `@public` itself, and moving it to code doesn't carry that over.
- **Check who calls a webhook yourself** (its signature). One that sends its secret as `Authorization: Bearer …` is refused: the backend takes it for a session token.
- **An `express.Router`** (or another app mounted in yours) hides its routes: they need a login as well, but a misspelled path isn't caught, and a listed `:name` also opens the Router's routes it matches. Put visitors' routes on the app itself.
- **Routes added before `unobase(backend)`** are outside all this in Hono and Express: open, and without `requireUser`. In Fastify they stop the backend at startup: `await app.register(unobase(backend))` comes first, with its `await`, and only plugins without routes may come before.

### Methods: `@method`

A function answers `POST`. The `@method` hint in its comment, on a line of its own, lists the methods it answers instead, the first its main one:

```sql
COMMENT ON FUNCTION public.list_my_projects() IS E'My projects, oldest first.\n@method post, get, query';
```

| Method | The arguments | The function |
|---|---|---|
| `GET` (and `HEAD`) | The query string: `?n=2&tags=a&tags=b` (an array: its name repeated; an empty one: `?tags=`, so an array of one empty text, `['']`, arrives as `[]`: use `POST` or `QUERY` for it). Simple types only: text, numbers, booleans, dates, uuids, enums, arrays of them | `STABLE` or `IMMUTABLE` |
| `QUERY` | A JSON body, any type: a read with a filter too large or too rich for a URL | `STABLE` or `IMMUTABLE` |
| `POST`, `PUT`, `PATCH`, `DELETE` | A JSON body | any |

- **`GET` and `QUERY` only read.** The browser sends the session cookie with a `GET` from another site (`SameSite=Lax`), so a function that may change data can't answer it: PostgreSQL's `STABLE` or `IMMUTABLE` says it doesn't. On a `VOLATILE` function, `@method get` is refused, with a warning at startup; a function left with no method isn't exposed. And since PostgreSQL lets a `STABLE` function call one that writes, `GET` and `QUERY` run in a read-only transaction: a write fails, answered `405 method_not_allowed`, nothing changed, and the backend's log names the function.
- **Cache:** a `GET` answer says `Vary: Cookie, Authorization`, and `Cache-Control: private` when a session asked, so a shared cache (a CDN) never keeps one user's result for another; an anonymous one it may.
- **Another method** answers `405 method_not_allowed`, with `Allow` naming the function's.
- **The client:** `client.rpc('list_my_projects', {}, { method: 'GET' })` ([client.md](client.md)). The spec has an operation per method, `QUERY`'s too (OpenAPI 3.2, [openapi.md](../database/openapi.md)).
- **Moved to code:** a route on the same method and path replaces the function for that method.

### A limit of its own: `@max-body-size-kb`

`backend.max-body-size-kb` is the general limit. One function that needs more, an import for example, says so in its comment, on a line of its own, and the others (the logins, open to everyone) keep the setting's:

```sql
COMMENT ON FUNCTION public.import_orders(jsonb) IS E'Imports orders.\n@max-body-size-kb 10240';
```

- **A number of KB,** from 1 to 102400 (100 MB), larger or smaller than the setting.
- **Anything else on that line** (`10mb`, spaces before it) isn't the hint, nor is the hint written twice: the function keeps the setting's limit, and the backend warns at startup. It warns too on a function that only answers `GET`, which has no body.
- **To take it away, write the comment again** without it: like `@public`, it stays in the database when the comment is only deleted from the file.
- **A route of yours** has the same in `openapi.yaml`, functions moved to code included ([openapi.md](../database/openapi.md#arguments-checked)).

**`/rpc` rules:** SQL defaults apply to omitted arguments; unknown or missing arguments → `400`; unknown function → `404`. The result is serialized to JSON by PostgreSQL (a row → object, or `null` when there is none, `SETOF` → array, `RETURNS TABLE (…)` → array of objects of its columns, or of values for one column, scalar → value, `void` → `204`).

Not exposed (logged as a warning): overloaded function names, unnamed / `OUT` / `INOUT` / `VARIADIC` arguments, functions returning `trigger` or other pseudo-types. `RETURNS TABLE (…)` is exposed: a few columns without a type of their own (no migration needed).

A function can move to code at any time: a route on the same `/rpc/<name>` path replaces it, and the frontend doesn't notice (see [Move a SQL function to Node](sql-to-node.md)).

Background jobs run inside the backend, on every instance (see [jobs.md](../features/jobs.md)), and so do emails: SQL calls `ub_email.send()`, the backend sends over SMTP (see [email.md](../features/email.md)).

- **Access rules:** signup, login, logout, the email-link endpoints, public files, health, the `@public` functions and your `publicRoutes` are open ([who may call](#who-may-call-public)); everything else needs a login (401 otherwise).
- **Exposed functions** are read from the catalog and cached. In dev mode, at most once a second, the backend looks at the latest entries of the migration history tables and reloads the list if a migration ran, so new and changed functions are exposed after `migrate` without a restart. Otherwise the list is read once. See [Dev mode and environment](configuration.md#dev-mode-and-environment).
- **Request bodies:** at most `backend.max-body-size-kb` KB, else a 413 `payload_too_large`: for the SQL functions, the logins and every other endpoint of the framework, and for the JSON body of your own routes that `openapi.yaml` describes ([your framework's limit](#frameworks) applies after it). No more than that is kept in memory, whatever is sent. Where a login is needed, a visitor gets the 401 first.
- **Uploads:** at most `storage.max-file-size-mb` MB (413 above), of the types `storage.allowed-types` lists (415 otherwise) ([storage.md](../features/storage.md#limits)).
- An unknown path answers 404 `{"error": "not_found"}`.

### SQL errors

They are HTTP errors, with their message (`{"error", "message"}`), from `/rpc` and from your own routes:

| In SQL | SQLSTATE | Response |
|---|---|---|
| `RAISE EXCEPTION 'The title is too short'` | `P0001` | 400 `function_error` |
| `RAISE EXCEPTION 'No ticket %', id USING ERRCODE = 'P0002'`, or `SELECT … INTO STRICT` without a row | `P0002` | 404 `not_found` |
| `RAISE EXCEPTION 'Admins only' USING ERRCODE = '42501'`, row-level security, a missing privilege | `42501` | 403 `forbidden` |
| A unique constraint: the value is already there | `23505` | 409 `conflict` |
| An exclusion constraint: the value overlaps another (two bookings of the same slot) | `23P01` | 409 `conflict` |
| Another constraint (not null, foreign key, check), or bad data (`'x'` for a uuid) | `23…`, `22…` | 400 `invalid_input` |
| `RAISE EXCEPTION 'Out of stock' USING ERRCODE = 'SH001'` | your own | 400 `SH001`, the code itself |
| Anything else: a bug in the SQL, a deadlock, a timeout | | 500 `internal_error`, logged. The message only in dev mode |

**Your own codes** let a frontend tell your errors apart without reading the message. A code is five digits or capital letters. Start yours with a letter from I to Z (the SQL standard keeps A to H for itself), and check that PostgreSQL doesn't use its first two characters ([its list](https://www.postgresql.org/docs/current/errcodes-appendix.html)): `SH001` works, `P0010` and `XX001` stay a 500.

A constraint's error also has its name, `{"error": "conflict", "message": …, "constraint": "projects_name_key"}`, so a frontend can say which value is taken without reading the message ([client.md](client.md)). Name the constraints it checks: `name text CONSTRAINT projects_name_key UNIQUE`. Not null has none: PostgreSQL only names the column, in the message. Its `DETAIL` is never sent: it may hold the whole row.

### Custom endpoints

The [native startup](#native-startup) examples use the same request API as the demo in `projects/demo/backend/src/main.ts`. After installing the Hono middleware, add application routes in Hono.

```ts
app.get('/custom/project-stats', async (c) => {
  const [stats] = await c.var.unobase.db.run(sql =>
    sql`SELECT count(*) AS count FROM protected.projects WHERE owner_id = ub_auth.user_id()`,
  );
  return c.json({ projectCount: Number(stats!.count) });
});
```

- `db.asUser(id, …)` runs as that user, as a SQL function does: `ub_auth.user_id()` is theirs, and the tables' policies apply; `db.asSystem(…)` runs without a user, as an explicit opt-in.
- `requireUser(c)` gives the logged-in user (401 otherwise), `requireRole(c, 'admin')` also checks an app role (403 otherwise, [roles](../auth/authentication.md#roles)). From the adapter's package, on its framework's request: `requireUser(req)` in Express, `requireUser(request)` in Fastify. `sqlOptions(c)` gives `db.asUser` what SQL knows of the session besides its user (two-factor, external roles).
- Describe each custom endpoint in the backend's spec, `openapi.yaml` next to its `src/` (`openapi.file`; each backend of a project has its own): **the calls are checked against it before your code runs** ([arguments, checked](../database/openapi.md#arguments-checked)), and it is merged into `/openapi.json` and typed in the client. In dev mode, the backend warns about routes the spec doesn't describe, and operations it describes that no route answers. See [openapi.md](../database/openapi.md#custom-endpoints-the-projects-own-spec).

### Typed queries: `types`

Your backend's own queries (`db.asUser`, a job's `job.db`) read the project's tables. `unobase types` writes their TypeScript types, the same the frontend uses ([types.md](../database/types.md)):

```ts
import type { ProjectRow } from '../../shared/types.ts';

const [project] = await db.asUser(user.id, (sql) => sql<Pick<ProjectRow, 'id' | 'name'>[]>`SELECT id, name FROM protected.projects …`);
```

- **Every table, view, composite type and enum** (a table `projects` gives `ProjectRow`), as core's pool gives them: dates and times are Temporal values, `bigint` a `number`, `numeric` a `string`; the columns keep their SQL names (`created_at`).
- **Kept up to date:** run it again after `unobase migrate`; `unobase types --check` fails when a file is out of date (CI). With Nx: `<project>-unobase:types` and `types-check`.

## Technology

| Need | Choice | Why |
|---|---|---|
| HTTP | **The project's choice: Hono, Express, Fastify or NestJS** ([Frameworks](#frameworks)); the features need none of them | The features' routes are on web-standard `Request`/`Response`, with a small router, cookies and Server-Sent Events of core's: no framework in the features' dependencies. Hono is the default (very small, web-standard itself). |
| TypeScript | **Run directly by Node 26** (type stripping) in this repository | No build step for the apps. Types are checked with `tsc --noEmit` in CI. The npm package is compiled to `dist/` when it is published ([cli.md](cli.md#publishing)), because Node doesn't run TypeScript from `node_modules`. |
| PostgreSQL | **`postgres`** (postgres.js) | No dependencies, fast, easy transactions, safe SQL templates |
| Authentication | **Better Auth** (`better-auth`, the builder's version, [Versions](#versions)) | Users, passwords (scrypt), sessions, and later social login, passkeys and two-factor, in `ub_auth` ([better-auth.md](../auth/better-auth.md)) |
| S3 | **`aws4fetch`** | Very small. The full AWS SDK is heavy for three operations (put, get, delete). |
| Migration check (tests) | **`node:zlib` `crc32`** | Built in, no dependency |

**Why Node:** a Node server needs much less memory than a JVM (~50–80 MB at idle, against ~250–400 MB), starts in under a second, and fits the cheapest instances and plans. **In production, the server only runs Node**: Flyway, which needs Java, runs in GitHub Actions before each deploy, never on the production server ([migrations.md](../database/migrations.md)).

Because TypeScript runs directly, only syntax that can simply be removed is allowed: no `enum`, no `namespace`, no constructor parameter properties. The compiler setting `erasableSyntaxOnly` enforces this. Imports name the `.ts` file (`./config.ts`).

## Features

The backend is made of **features**, each an npm package, so that a backend brings only the code and the dependencies it uses ([architecture.md](../contributing/architecture.md#the-backend-split-into-packages-with-an-adapter-per-framework)): `@unobase/core` (always), then `auth`, `rpc`, `storage`, `realtime`, `jobs`, `email` (needs `jobs`), `openapi` (needs `rpc`) and `admin`. A backend imports the features it uses, and installs only their packages:

```ts
import { createBackend } from '@unobase/core';
import { auth } from '@unobase/auth';
import { requireUser, serve, unobase } from '@unobase/hono';
import { jobs } from '@unobase/jobs';
import { rpc } from '@unobase/rpc';
import { Hono } from 'hono';

const backend = await createBackend({
  features: [auth(), rpc(), jobs({ handlers: { announce: async (job) => console.log(job.payload) } })],
});
const app = new Hono();
app.use(unobase(backend));
app.get('/custom/hello', (c) => c.json({ hello: requireUser(c).email }));
await serve(app, backend);
```

- **`backend`** has what every feature made: `db`, `config`, `jobs`, `store`, `functions`, `mailer`, `realtime`, `live`, `auth`. A field is there when its feature is.
- **A misspelled option is refused** when the backend starts (`createBackend: unknown option "feature"`), in `jobs({ … })` and `admin({ … })` too: Node doesn't check types, and a backend that lost its features would be open to everyone.
- **Without `auth`:** no login, every request is anonymous; the access rule (login required except on open paths) is off: the SQL functions and the project's routes decide.
- **The example projects** use every feature: demo, accounts and shop in Hono, helpdesk in Fastify, partner in Express. The backend's tests start it with every feature too, in Hono (`start()` of `@unobase/testing`, `framework/packages/testing`).

## Frameworks

### Native startup

Keep your application's `listen()`, routing, dependency injection and error handling. Install Unobase before application routes and body parsers. The examples below assume the generated [backend settings](#its-settings-configyaml) and these imports.

```ts
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
```

**Hono** uses a typed context variable. Add routes directly or mount a sub-app.

```ts
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { install, roleMiddleware, errorHandler } from '@unobase/hono';

const app = new Hono();
const ub = await install(app, { features: [auth(), rpc()] });
app.onError(errorHandler(ub.backend)); // optional JSON error handler
const orders = new Hono();
orders.get('/', roleMiddleware('admin'), async c => {
  const rows = await c.var.unobase.db.run(sql => sql`SELECT * FROM public.all_orders()`);
  return c.json(rows);
});
app.route('/orders', orders);
await ub.start();
const server = serve({ fetch: app.fetch, port: ub.backend.config.port });
```

**Express** uses the request object and ordinary router middleware.

```ts
import express from 'express';
import { install, roleMiddleware } from '@unobase/express';

const app = express();
const ub = await install(app, { features: [auth(), rpc()] });
app.use(express.json());
const orders = express.Router();
orders.get('/', roleMiddleware('admin'), async (req, res) => {
  const rows = await req.unobase.db.run(sql => sql`SELECT * FROM public.all_orders()`);
  res.json(rows);
});
app.use('/orders', orders);
await ub.start();
const server = app.listen(ub.backend.config.port);
```

Call `ub.start()` after registering routes so Unobase can validate `publicRoutes` and discover SQL overrides. Express cannot enumerate a mounted router's full paths. Register RPC replacements directly on the app. In both examples, stop accepting connections with `server.close()` and call `await ub.close()` in your shutdown handler so workers and open streams can finish.

**Realtime on Hono or Express** needs the HTTP server for WebSocket upgrades. Create it before listening. Replace the last two lines of either example with these lines, importing `createServer` from `node:http`. For Hono use `createServer(getRequestListener(app.fetch))` with `getRequestListener` from `@hono/node-server`.

```ts
const server = createServer(app); // Express
await ub.start(server);
server.listen(ub.backend.config.port);
```

**Fastify** uses a plugin. Registration must finish before routes are added. Fastify starts Unobase in `onReady` and shuts it down with `app.close()`, including realtime.

```ts
import Fastify from 'fastify';
import { unobasePlugin, roleHook } from '@unobase/fastify';

const app = Fastify();
await app.register(unobasePlugin, { features: [auth(), rpc()] });
await app.register(async orders => {
  orders.get('/', { preHandler: roleHook('admin') }, request =>
    request.unobase.db.run(sql => sql`SELECT * FROM public.all_orders()`),
  );
}, { prefix: '/orders' });
await app.listen({ port: app.unobase.config.port });
```

**Request identity.** The examples use the shop's `public.all_orders()`. A request exposes `user` (possibly null), `requireUser()`, `requireRole(role)` and `db.run(work)`. Each run requires a signed-in user and opens a transaction with the caller's PostgreSQL role, user ID, external roles and two-factor status. Keep related statements in one callback for atomicity. A service can accept a `RequestDb` from `@unobase/core` without importing a web framework.

**Lifecycle and migration.** Existing `createBackend()`, `unobase(backend)` and `serve(app, backend)` remain supported. To own the server, replace the middleware with `await install(app, backend)` and use native startup. In Fastify pass `{ backend }` to `unobasePlugin`. Use one startup path per instance. The host app handles process signals and application errors. Unobase continues to handle errors from its own endpoints. Waiting for startup completes route checks and feature initialization before accepting requests.

**Workers and scripts.** `createUnobase` from `@unobase/core` accepts the same options as `createBackend`. You can also use its return value directly with `install` or `UnobaseModule.forRoot`. For a standalone worker use `const ub = await createUnobase({ features: [jobs()] })`, then `await ub.start()` and `await ub.close()` on shutdown. The application runtime has privileged database access. Only pass the request database to services acting on a user's behalf.

### Managed startup

Your backend is an app of its framework: **Hono, Express, Fastify or NestJS**. The features don't depend on any of them: their routes are written on the web's standard `Request` and `Response`, with a small router, cookies, a body limit and Server-Sent Events from core (`framework/packages/core/src/http/`). Each framework has an **adapter**, `@unobase/<framework>`:

| | Hono | Express | Fastify |
|---|---|---|---|
| First in the app | `app.use(unobase(backend))` | `app.use(unobase(backend))`, before `express.json()` | `await app.register(unobase(backend))` |
| The user in a route | `requireUser(c)` | `requireUser(req)` | `requireUser(request)` |
| Serving | `await serve(app, backend)` | `await serve(app, backend)` | `await serve(app, backend)` |
| Install | `@unobase/hono hono` | `@unobase/express express` (and `@types/express`) | `@unobase/fastify fastify` |

The app of [Your backend](#your-backend), in Express and in Fastify (`backend` made the same way):

```ts
import { requireUser, serve, unobase } from '@unobase/express';
import express from 'express';

const app = express();
app.use(unobase(backend));
// After it: the framework's routes read their own bodies. Express's own limit is 100 KB: here, the setting's.
app.use(express.json({ limit: backend.config.maxBodySizeKb * 1024 }));
app.get('/custom/hello', (req, res) => {
  res.json({ hello: requireUser(req).email });
});
await serve(app, backend);
```

```ts
import { requireUser, serve, unobase } from '@unobase/fastify';
import Fastify from 'fastify';

const app = Fastify();
await app.register(unobase(backend));
app.get('/custom/hello', async (request) => ({ hello: requireUser(request).email }));
await serve(app, backend);
```

- **How a request goes:** the adapter hands it to the backend (`backend.handle(request)`): CORS, who is calling, the access rule, then the features' routes. One of them answers (`/auth`, `/rpc`, `/storage`…), or the request is the project's: the adapter puts who is calling on the framework's request, the CORS headers on its response, and lets the framework route it.
- **Bodies:** the framework's routes read their own body, only when they answer; the project's routes read theirs with the framework as usual. In Express, `unobase(backend)` comes before the body parsers; in Fastify it answers in an `onRequest` hook, before Fastify reads the body.
- **The size of a body:** your framework has its own limit for your routes, which `backend.max-body-size-kb` doesn't raise: 100 KB in Express and NestJS, 1 MB in Fastify, none in Hono. Give it the setting: `express.json({ limit: backend.config.maxBodySizeKb * 1024 })`, `Fastify({ bodyLimit: backend.config.maxBodySizeKb * 1024 })`, or in NestJS `app.useBodyParser('json', { limit: backend.config.maxBodySizeKb * 1024 })` on a `NestExpressApplication`, after `app.use(unobase(backend))`. It is the only limit of a route `openapi.yaml` doesn't describe, and of a form, described or not: in Express, give it to `express.urlencoded` too. In Hono, which has none, add its `bodyLimit` middleware to those routes.
- **One route with a larger body** (`x-max-body-size-kb` in `openapi.yaml`) needs your framework's limit raised for it too. In Hono, nothing to do. In Fastify, on the route: `app.post('/custom/import', { bodyLimit: 10240 * 1024 }, …)`. In Express, its own parser, before the one for all: `app.use('/custom/import', express.json({ limit: 10240 * 1024 }))`. In NestJS the same line, with `json` from `express`, then `app.useBodyParser('json', …)`: Nest adds no JSON parser of its own once there is one, and your other routes would get no JSON body.
- **`serve(app, backend)`** answers errors and unknown paths with the framework's JSON (`{"error", "message"}`; an `ApiError` keeps its status, a PostgreSQL error is mapped like in `/rpc`), lists the app's routes for the backend (a project route on `POST /rpc/<name>` replaces that function; dev mode warns about routes the spec doesn't describe), starts the features, listens on `backend.port`, then attaches what needs the HTTP server (realtime's WebSockets).
- **Express and Fastify** run on Node's HTTP server: core turns their requests into standard ones and writes the standard responses back, streaming (`toRequest`, `sendResponse`). Hono's requests are standard already.
- **Tests:** one scenario for the three adapters and NestJS (`frameworkTests()` of `@unobase/testing`: signup, the user in a project route, its body, a replaced function, errors, CORS, a file, the events stream), run by `framework/packages/{hono,express,fastify}/test` (NestJS in `express/test/nestjs.it.ts`). The native startup tests in `framework/packages/nestjs/test/native.it.ts` run all four frameworks with concurrent SQL transactions. The company's E2E tests run helpdesk in Fastify and partner in Express; CI also starts a builder's backend in a new project (`tools/builder-backend.ts`, Hono), with every feature and with `rpc` only.

### NestJS

**NestJS on Express** can use `@unobase/nestjs`. Import `UnobaseModule.forRoot` once in the root module. Nest manages startup and shutdown, and injects `UnobaseDb` into services. The module registers the Express middleware before Nest parses bodies.

```ts
import { Controller, Get, Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import type { CurrentUser as User } from '@unobase/core';
import { CurrentUser, Roles, UnobaseDb, UnobaseModule } from '@unobase/nestjs';

@Injectable()
class OrdersService {
  constructor(private readonly db: UnobaseDb) {}

  list() {
    return this.db.run(sql => sql`SELECT * FROM public.all_orders()`);
  }
}

@Controller('orders')
class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get()
  @Roles('admin')
  list() {
    return this.orders.list();
  }

  @Get('me')
  me(@CurrentUser() user: User) {
    return { email: user.email };
  }
}

@Module({
  imports: [UnobaseModule.forRoot({ features: [auth(), rpc()] })],
  controllers: [OrdersController],
  providers: [OrdersService],
})
class AppModule {}

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  await app.listen(3000);
}
void bootstrap();
```

`@Roles()` includes the guard and requires every listed role. `@CurrentUser()` requires a login. Controllers in other modules can inject the same request-scoped provider. For application-level work, inject the singleton with `@Inject(UNOBASE)` using the token exported by `@unobase/nestjs`. Nest guards, pipes and interceptors apply to controllers. SQL endpoints run in middleware and use the [RPC access rule](#who-may-call-public). Call `await app.close()` when testing.

**Express middleware alternative.** To use the adapter directly, keep `@unobase/express` and the managed startup API.

```ts
import { NestFactory } from '@nestjs/core';
import { serve, unobase } from '@unobase/express';
import 'reflect-metadata';

import './decorators.ts'; // from here on, SWC compiles the files Node loads (below)

// const backend = await createBackend(…), as in Your backend
const { AppModule } = await import('./app.module.ts');
const app = await NestFactory.create(AppModule);
app.use(unobase(backend)); // before Nest's body parsers, which it adds when the app starts
await serve(app, backend);
```

- **In a controller:** `hello(@Req() req: Request) { return requireUser(req).email; }` (with `requireUser` from `@unobase/express`, `import type { Request } from 'express'`).
- **`serve(app, backend)`** recognizes a Nest app: it adds `errorFilter(backend)` as a global exception filter (the framework's JSON for every error: an `ApiError` keeps its status, Nest's own exceptions theirs, `NotFoundException` is `not_found`), starts the app (`init`) so that the backend knows its routes, then listens.
- **No build step, like the other backends.** Node's type stripping doesn't run decorators, nor the type metadata Nest's dependency injection reads. `src/decorators.ts` registers a module hook (`registerHooks`) that compiles the backend's `.ts` files with **SWC** as Node loads them (legacy decorators, `emitDecoratorMetadata`). `main.ts` stays plain TypeScript: it imports `./decorators.ts`, then the decorated files with `await import(…)`, after the hook. `node --watch` restarts on their changes too. With a build step of your own (`nest build`), none of this is needed.

```ts
// src/decorators.ts
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

import { transformSync } from '@swc/core';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.startsWith('file:') || !url.endsWith('.ts') || url.includes('/node_modules/')) {
      return nextLoad(url, context);
    }
    const filename = fileURLToPath(url);
    const { code } = transformSync(readFileSync(filename, 'utf8'), {
      filename,
      sourceMaps: 'inline',
      module: { type: 'es6' },
      jsc: {
        target: 'es2024',
        keepClassNames: true,
        parser: { syntax: 'typescript', decorators: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
      },
    });
    return { format: 'module', source: code, shortCircuit: true };
  },
});
```

- **Its `tsconfig.json`:** `experimentalDecorators` and `emitDecoratorMetadata`, without `erasableSyntaxOnly` (constructor parameter properties, for injection).
- **Its libraries:** `@unobase/express` and `express`, `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express`, `reflect-metadata`, `rxjs` and `@swc/core` (and `@types/express`) ([Versions](#versions)).

## Versions

**What a version promises your backend:** `@unobase/core`'s names (`createUnobase`, `createBackend`, `ApiError`, `ConfigError`, and the types `Backend`, `BackendOptions`, `Feature`, `Db`, `UnobaseConfig`…), the features' and the adapters' exports, and the HTTP API. `@unobase/core/internal` is the framework's own packages' (the router, cookies, SSE, tokens, migrations the features are written with): released with them, it changes in any version. Your backend never imports it.

**The versions of the libraries are the builder's:** security fixes without waiting for a release of ours, and the same versions as their other projects.

- **The @unobase packages fix none.** Every library a package uses is a **peer dependency**, at least the version we test with, without an upper bound: `postgres >=4.2.0` (core), `better-auth >=1.7.29` and its plugins, `jose`, `kysely-postgres-js` (auth), `aws4fetch` (storage), `ws` (realtime), `nodemailer` (email), `yaml`, `ajv` and `ajv-formats` (openapi), the framework (the adapters). It is installed once, at the backend's version.
- **Your backend lists them**, in its `package.json` (or your monorepo's root, or its catalog: your choice). npm, pnpm and Bun install a package's missing peer dependencies themselves, at their newest version; Yarn doesn't (it warns): add them. The versions we test are the least each package accepts (`npm view @unobase/auth peerDependencies`).
- **Between the @unobase packages:** `^` their version, so that one can be updated without the others.
- **This repository:** its root `package.json` lists every library, at the version we test with. The examples' backends list everything they use at `*`; their `@unobase/*` packages are the repository's workspaces.
- **What we test:** the versions in the repository's lockfile. A version past them is the builder's choice: a new minor version of Better Auth may expect tables the framework's migrations don't have yet ([better-auth.md](../auth/better-auth.md)).

## Layout

The framework's packages, and a small app in each project.

```text
framework/packages/core/         @unobase/core: settings, database, request user, createBackend() with the features, the HTTP layer
framework/packages/<feature>/      @unobase/<feature>: auth, rpc, storage, realtime, jobs, email, openapi, admin
framework/packages/<framework>/  @unobase/<framework>: the adapters, hono, express, fastify, nestjs
projects/demo/backend/           the demo app: the backend in a Hono app, plus custom routes
```

- **npm workspaces**, like the client: the demo uses the local framework code.
- **Nx targets:** each package (`core`, `auth`…, `hono`…): `typecheck`, and where it has tests, `test` (unit tests, no Docker) and `integration-test` (real PostgreSQL, Flyway, Mailpit and RustFS, needs Docker). The tests share `@unobase/testing` (`framework/packages/testing`, never published): `startDatabase()` (the database) and `start()` (the backend with every feature). `demo-backend` (the app): `serve` and `dev` (Node `--watch`, reloads on changes to the app or the framework; `backend-config` first), `typecheck`.
- **No image:** the backend runs with Node on the machine (`nx serve`, `nx dev`); a deployment builds its own ([deployment.md](../deploy/README.md)).

## Database conventions

| What | Rule |
|---|---|
| **Passwords and sessions** | Better Auth's, in `ub_auth` ([authentication.md](../auth/authentication.md#auth-tables)). Session tokens are read from `Authorization: Bearer` first, then the session cookie (`unobase_session`). |
| **Request roles** | Each request runs in a transaction with `SET LOCAL ROLE anon` or `authenticated` and `set_config('app.user_id', …, true)`. |
| **RPC results** | Written as JSON by PostgreSQL, not by the backend. |

## Startup check rules

When the code gives it the project's `db/` folder (`db.location`, as the framework's tests do), the backend checks at startup that the database is up to date, and refuses to start otherwise ([migrations.md](../database/migrations.md#startup-check)); a backend reading its `config.yaml` doesn't. It compares the SQL files with Flyway's history tables, read-only, using Flyway's checksum: CRC32 of the file's lines without their line endings, with a byte order mark at the start removed (the CRC32 of the text with every `\r` and `\n` removed, as a signed 32-bit integer). Unit tests pin values computed by Flyway 13.13 itself; an integration test compares with the checksums Flyway stored, for every file. It applies the rules of Flyway's `validate` with its default settings (`framework/packages/core/src/migrations/check.ts`):

| Found | Result |
|---|---|
| A `V` script not in the history (even below the latest applied version) | Pending migration |
| A `V` script whose checksum or description differs from the applied one | Edited migration |
| An `R` script never applied, or whose last successful run has another checksum | Pending change |
| An applied `V` script with no local file | Not found locally. Applied versions above every local one are ignored ("future" migrations of a newer release), and so is a deleted `R` script. |
| A baseline (`flyway baseline`: a database Flyway took over) | The `V` scripts up to its version count as applied |
| A row with `success = false` | Failed migration |
| Two `V` scripts with the same version (`1.0` equals `1`) | Duplicate |
| No history table | Never migrated |
| `${…}` in a project script | Refused: only callbacks may use placeholders, because Flyway's checksum of a repeatable script includes the replaced values |

Callbacks (`framework/packages/core/sql/callbacks`) are not migrations and are not checked. It also refuses to start if a table exists in `public`.

## Still open

- Where the production database lives is the project's choice: a hosted PostgreSQL in the guides ([deployment.md](../deploy/README.md#guides)).
