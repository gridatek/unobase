# Backend

> Status: built. Code: `framework/packages/core` and the features (`framework/packages/auth`, `rpc`, `storage`, `realtime`, `jobs`, `email`, `openapi`, `admin`), each an npm package (`@unobase/core`, `@unobase/auth`…), published with the `unobase` command ([cli.md](cli.md#publishing)); a project's backend is the builder's, in their stack, using them ([Your backend](#your-backend)); the demo's is `projects/demo/backend`. Deployment: the [guides](../deploy/README.md).

See also: [architecture.md](../contributing/architecture.md) · [database-structure.md](../database/database-structure.md) · [migrations.md](../database/migrations.md)

`backend` is the app every request goes through (see [Access rule](../contributing/architecture.md#access-rule)). It is the only component that holds database credentials. It runs on **Node**.

## Your backend

**The backend is yours, in your stack:** the framework gives packages, never generated code. Write it in your repository, next to the project's `unobase/` ([`unobase init`](cli.md#starting-a-project)):

1. **Install** `@unobase/core`, the [features](#features) you need, and your framework's [adapter](#frameworks) with the framework:

   ```bash
   npm install @unobase/core @unobase/auth @unobase/rpc @unobase/hono hono @hono/node-server
   ```

   Their libraries (`postgres`, `better-auth`…) are peer dependencies, whose versions are yours ([Versions](#versions)).
2. **Write `src/main.ts`.** Install Unobase before registering application routes.

   ```ts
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

3. **Run it**, after `unobase up`: first `npx unobase backend-config` in the Unobase folder, which writes `backend/config.yaml`, then `node --env-file=backend/.env --watch backend/src/main.ts`, with `UB_DEV_MODE=true` in `backend/.env`, a file of this machine (keep it out of Git). `UB_DEV_MODE=true node …` does the same, but not in PowerShell nor cmd. Unobase never opens a `.env` itself: [set the variables as you like](configuration.md#variables-name).

The nearest `package.json` needs `"type": "module"` (`npm pkg set type=module`): `npm init -y` writes `commonjs`, and Node then refuses `import`.

### Its settings: `config.yaml`

The backend never reads `unobase.yaml`: pointed at it, it stops and says to run `unobase backend-config`. The CLI reads `unobase.yaml` and writes the backend its own file, in its [app](configuration.md#the-apps)'s `config-dir`:

```yaml
# unobase/unobase.yaml
apps:
  api:
    type: backend
    config-dir: ../backend
```

`npx unobase backend-config` (in the Unobase folder) writes `backend/config.yaml`: the environment's settings (`--env`, `local` by default) as the files write them, `${…}` kept.

```yaml
# backend/config.yaml
url: http://localhost:10101
port: 10101
max-body-size-kb: 1024
function-timeout-seconds: 30
main-frontend: web
frontends:                       # who may call it
  web:
    url: http://localhost:10100
  dashboard:
    url: http://localhost:10108
db:
  host: localhost
  port: 10102
# … the rest as in unobase.yaml
```

It is the file of one app: its settings are at the top, without `apps` nor its name, then which [frontend](configuration.md#the-apps) has `main: true`, and each by its name, with its address. One server for the pages and the API has no `frontends`: its own address.

Unobase reads it by itself: the `config.yaml` one folder above the script that started the process (`backend/src/main.ts`, or a build's `backend/dist/main.js`), wherever it runs from; `mountUnobase(app, { config })` names another (a `config-dir` elsewhere). It fills the `${…}` from its variables at startup, and `UB_ENV` and `UB_DEV_MODE` work as always. Write it again after changing `unobase.yaml` (in this repository, `nx serve` writes it first). Keep it out of Git: it is generated, for one environment, and in Git it would be your machine's. It never has the migrations' account (`db.migration-user`), the tables' owner, whom row-level security doesn't bind. The backend doesn't check the database against `db/` at startup: `unobase migrate` keeps it current. For a deployment, `npx unobase backend-config --env production` writes the same file with production's settings, where the backend is built or started, usually in its workflow ([deployment.md](../deploy/README.md#guides)); it starts with `UB_ENV=production`.

- **TypeScript as it is:** Node 26 runs `.ts` files ([Technology](#technology)), [checked](#its-types-checked) apart; a build step of your own works too.
- **Settings in code:** `mountUnobase(app, { settings: { port: '8080' } })`, by key as in `config.yaml`, over the file's (`'db.pool-size'` for one in a section). A key that isn't a setting is refused.
- **The example projects** are backends written this way (`projects/<name>/backend/src/main.ts`).

### Its emails and translations

Run `npx unobase backend-config` in `unobase/` to include your [email templates](../features/email.md) and their HTML in the backend’s `config.yaml`. If you have [translations](../features/translations.md), run `npx unobase build` to copy the folder to each backend `config-dir`.

```text
backend/
├── config.yaml     environment settings and email templates
└── translations/   copied from unobase/emails/translations/
    ├── en.json
    └── fr.json
```

- Edit the files in `unobase/`. Keep the generated copies out of Git.
- Define templates in `email.built-in` or `email.custom` in `unobase.yaml`. For a value that varies by environment, use a variable like `subject: "${EMAIL_PREFIX:}Your new password"`. The backend fills it in at startup.
- Your app can read any file in `translations/` directly, even if you have no email templates. Unobase loads the top-level locale JSON files for emails and `ub.texts()`.
- Run `npx unobase backend-config` after changing templates or HTML. Run it when adding or removing the translations folder too, so it updates `translations-dir`.
- After changing translation files, run `npx unobase build`. Restart the backend after either command. In deployment, run both after your app's build if that build empties the output folder. [Nx caches the translation folder](cli.md#nx).

### Its types, checked

Node runs TypeScript without checking it. Your editor does, and `tsc`:

```bash
npm install -D typescript @types/node
```

```jsonc
// backend/tsconfig.json
{
  "compilerOptions": {
    "module": "nodenext",
    "types": ["node"],
    "strict": true,
    "noEmit": true,
    // Only what Node runs as it is.
    "allowImportingTsExtensions": true,
    "erasableSyntaxOnly": true,
    // Better Auth's types name packages you may not have.
    "skipLibCheck": true
  },
  "include": ["src"]
}
```

```bash
npx tsc -p backend/tsconfig.json
```

## Endpoints

`backend` serves two kinds of endpoints:

1. **Auto-exposed SQL functions (default).** Out of the box, `backend` exposes SQL functions from `unobase/db/functions/` as HTTP endpoints, with no code to write. Only functions in the **`fn`** schema are exposed; every other schema is private (see [Postgres schemas](../database/database-structure.md#postgres-schemas)).
2. **Custom endpoints (optional).** The developer can add their own endpoints for anything a SQL function is not suited to (e.g. webhooks, emails, payments).

### Endpoints provided by the framework

All under `/api`, so a proxy has one path to forward, and your frontend's pages can have any other address. Your own routes can be there too, or anywhere else: `/api/orders` is yours, only the names below are taken, with `/api/admin` (the [admin's routes](../features/admin.md)).

| Endpoint | Purpose |
|---|---|
| `POST /api/rpc/<name>` | Call `fn.<name>` — body: JSON object of named arguments, e.g. `{"project_name": "Website"}`. Other methods with `@method` ([below](#methods-method)) |
| `/api/auth/*` | Signup, login, logout, current user (see [authentication.md](../auth/authentication.md)) |
| `/api/storage/files`, `/api/storage/public` | Private and public files (see [storage.md](../features/storage.md)) |
| `GET /api/realtime/socket` | Realtime, a WebSocket (see [realtime.md](../features/realtime.md)) |
| `GET /api/openapi.json`, `GET /api/docs` | The API spec and Swagger UI, in dev mode only (see [openapi.md](../database/openapi.md)) |
| `GET /api/health` | Health check, for deployment tools: `{"status":"UP"}`, or a `503` when the database doesn't answer within 3 seconds. Busy isn't down: it has a connection of its own |

### Names: your SQL's names are your API's

**The names in your SQL are the names in your API.** `/api/rpc` renames nothing; the framework's own endpoints answer in camelCase.

| | Names | Example |
|---|---|---|
| `/api/rpc`, your SQL functions | As your SQL writes them: the arguments, the columns | `{"project_name": "Website"}` → `{"id": …, "owner_id": …, "created_at": …}` |
| The framework's endpoints (`/api/auth`, `/api/storage`…) | camelCase | `{"id": …, "contentType": …, "createdAt": …}` |
| Your custom endpoints | As your code writes them | `c.json(rows)` answers your columns' names, as `/api/rpc` does |

- **One name from the table to the frontend:** a column `created_at` is `project.created_at` in the backend's queries and in the frontend, so one generated type, `Tables<'projects'>`, serves them all ([types.md](../database/types.md)).
- **Moving a function to the backend keeps the names and the values:** its query's rows have the same ones ([values](../database/types.md#values-in-javascript)).

### Who may call: `@public`

**A function needs a login.** Without one, the call gets a 401 `unauthorized`, before its arguments are read or any of its SQL runs, so a function needn't check it: `ub.user_id()` is the logged-in user.

A function for visitors too says so in its comment, `@public` on a line of its own:

```sql
COMMENT ON FUNCTION fn.list_products() IS E'The products on sale.\n@public';
```

- **In a `@public` function**, `ub.is_anonymous()` is true for a visitor, and `ub.user_id()` is null.
- **The backend's log lists them** at startup (`without a login: [list_products]`), and the API spec says it per function.
- **To close it again, write the comment again** without `@public` (or `COMMENT ON FUNCTION … IS NULL`), and migrate. **Deleting the comment from the file, or commenting it out, closes nothing:** PostgreSQL keeps a function's comment through `CREATE OR REPLACE FUNCTION`, so the file looks private while visitors can still call the function. `unobase migrate` warns about each one: open to visitors in the database, and no SQL file says `@public`. It can't see a comment written by dynamic SQL (`EXECUTE format('COMMENT ON …')`), and warns about that function too: if it's meant to be open, write a plain `COMMENT ON FUNCTION` instead.
- **Anything else on that line** (`@public soon`, or spaces before it) isn't the hint: the function keeps needing a login, and the backend warns at startup.
- **Roles** are the function's to check, with `PERFORM ub.has_role_or_throw('admin')` ([roles](../auth/authentication.md#roles)); and so is whose rows it answers ([whose rows](../auth/authentication.md#whose-rows)).
- **Your own routes** follow the same rule, with `publicRoutes` instead of a comment ([below](#your-routes-publicroutes)).
- **Without the `auth` feature** nobody can log in, so no function asks for it.

#### Your routes: `publicRoutes`

**A route of your backend needs a login too:** without one, the call gets a 401 before your code runs. The routes for visitors (a webhook, a public page's data) are listed in one place:

```ts
const ub = await mountUnobase(app, {
  features: [auth(), rpc()],
  publicRoutes: ['/api/stripe-webhook', '/api/products/:id'],
});
```

- **As the route writes it**, `:id` included. A path no route has stops the backend at startup, and the log lists the open ones (`routes without a login: […]`).
- **Every method of the path is open.** To open only one, give the other its own path, or start it with `getCurrentUserOrThrow`.
- **Two routes for one address must both be listed:** with `/api/products/export` not in the list, it keeps needing a login, although `/api/products/:id` matches it. A route for every address (`app.get('*', …)`, to serve pages) answers all your `GET` routes too: a listed one stops the backend at startup, with the name of both. Your `POST` routes aren't concerned.
- **To serve a frontend too,** the simplest is a static host in front of both, on one address ([deployment](../deploy/README.md#a-same-origin-through-the-host-recommended)). From the same backend, in Hono and Express, add its files before `mountUnobase(app, options)`: `app.use(express.static('dist'))`. They are open, and an address that is no file goes on to your routes.
- **To write its pages with a template engine** (Handlebars, EJS…): routes as the others, with their texts [in each user's language](../features/translations.md#pages-from-a-template-engine).
- **To render its pages on the server (SSR)** in the same Node.js app: mount Unobase on an app of its own, which gets `/api`, and give everything else to your pages. They are then beside Unobase, open to visitors, with nothing to list in `publicRoutes`. `projects/blog` does it with Hono and Angular, `projects/blog-react` with Hono and TanStack Start. It is then [one folder to deploy](../deploy/README.md#one-folder-the-pages-and-the-api-together). For pages that show who is logged in:
  - **Call the API with the visitor's headers,** their `Cookie` among them: it answers as to them, `GET /api/auth/get-session` included. In the [quick start](../../README.md#4-the-api-and-the-server), `clientForPage()` in `src/api.server.ts` forwards the cookie and authorization headers.
  - **Send its `Set-Cookie` headers back with the page:** a session in use is renewed now and then. Without them, the browser logs out at the first date.
  - **Send the page with `Cache-Control: private, no-cache`,** so that no cache keeps it for someone else.
- **In Hono, `app.all('/shop/*', …)`** can't be told from a middleware (`app.use`): it doesn't close a listed route it matches. Start it with `getCurrentUserOrThrow`, or write `app.get`, `app.post`…
- **Only your routes.** The framework's paths (`/api/auth`, `/api/rpc`, `/api/storage`…) can't be listed; a SQL function says `@public` itself.
- **Check who calls a webhook yourself** (its signature). One that sends its secret as `Authorization: Bearer …` is refused: the backend takes it for a session token.
- **Another Express app mounted in yours** (`app.use('/shop', otherApp)`), or a path written as a regular expression, hides its routes: they need a login as well, but a misspelled path isn't caught, and a listed `:name` also opens those it matches. Put visitors' routes on the app itself, or in an `express.Router`: write its whole path, `/shop/items/:id`.
- **Your routes come after `mountUnobase(app, options)`**, or `await app.register(unobasePlugin, options)`, each with its `await`: one added before would be outside all this, so it stops the backend at startup, with its name.

### Methods: `@method`

A function answers `POST`. The `@method` hint in its comment, on a line of its own, lists the methods it answers instead, the first its main one:

```sql
COMMENT ON FUNCTION fn.list_my_projects() IS E'My projects, oldest first.\n@method post, get, query';
```

| Method | The arguments | The function |
|---|---|---|
| `GET` (and `HEAD`) | The query string: `?n=2&tags=a&tags=b` (an array: its name repeated; an empty one: `?tags=`, so an array of one empty text, `['']`, arrives as `[]`: use `POST` or `QUERY` for it). Simple types only: text, numbers, booleans, dates, uuids, enums, arrays of them | `STABLE` or `IMMUTABLE` |
| `QUERY` | A JSON body, any type: a read with a filter too large or too rich for a URL | `STABLE` or `IMMUTABLE` |
| `POST`, `PUT`, `PATCH`, `DELETE` | A JSON body | any |

- **`GET` and `QUERY` only read.** The browser sends the session cookie with a `GET` from another site (`SameSite=Lax`), so a function that may change data can't answer it: PostgreSQL's `STABLE` or `IMMUTABLE` says it doesn't. On a `VOLATILE` function, `@method get` is refused, with a warning at startup; a function left with no method isn't exposed. And since PostgreSQL lets a `STABLE` function call one that writes, `GET` and `QUERY` run in a read-only transaction: a write fails, answered `405 method_not_allowed`, nothing changed, and the backend's log names the function.
- **Anything else on that line** (`@methods get`, no method, spaces before it) isn't the hint, nor is the hint written twice: the function answers `POST`, and the backend warns at startup.
- **Cache:** a `GET` answer, an error too, says `Vary: Cookie, Authorization`, and `Cache-Control: private` when a session asked, so a shared cache (a CDN) never keeps one user's result for another; an anonymous one it may.
- **Another method** answers `405 method_not_allowed`, with `Allow` naming the function's.
- **The client:** `client.rpc('list_my_projects', {}, { method: 'GET' })` ([client.md](client.md)). The spec has an operation per method, `QUERY`'s too (OpenAPI 3.2, [openapi.md](../database/openapi.md)).

### A limit of its own: `@max-body-size-kb`

The backend's `max-body-size-kb` is the general limit. One function that needs more, an import for example, says so in its comment, on a line of its own, and the others (the logins, open to everyone) keep the setting's:

```sql
COMMENT ON FUNCTION fn.import_orders(jsonb) IS E'Imports orders.\n@max-body-size-kb 10240';
```

- **A number of KB,** from 1 to 102400 (100 MB), larger or smaller than the setting.
- **Anything else on that line** (`10mb`, spaces before it) isn't the hint, nor is the hint written twice: the function keeps the setting's limit, and the backend warns at startup. It warns too on a function that only answers `GET`, which has no body.
- **To take it away, write the comment again** without it: like `@public`, it stays in the database when the comment is only deleted from the file.
- **A route of yours** has your framework's limit instead ([body limits](#request-handling)).

### How many calls: `@rate-limit`

A function that costs something, or that a stranger could call all day (a contact form, a search), says how many calls it takes:

```sql
COMMENT ON FUNCTION fn.send_contact_form(text, text) IS E'Writes to us.\n@public\n@rate-limit 5/minute';
```

- **For each user**, wherever they are logged in; for a visitor, for each address (an IPv6 connection, which has many, counts as one). Behind a proxy, set [`client-address-header`](../auth/login-server.md#limits-per-address): without it, all your visitors share one count.
- **A number per `second`, `minute`, `hour` or `day`.** The time starts at the first call. Another period starts another count: nobody waits for the end of a limit you changed. All the instances of your backend share the counts, in `ub.call_counts`.
- **Past it, the function doesn't run:** `429 too_many_requests`, and `retryAfter`, the seconds to wait ([client.md](client.md#too-many-calls-retryafter)). A call that failed counts too.
- **A limit that isn't written so** (`5 per minute`, two of them) isn't ignored: the function isn't exposed, and the backend's log says why.
- **To take it away, write the comment again** without it: like `@public`, it stays in the database when the comment is only deleted from the file.

In a route of yours, the same limit has a name, before the work:

```ts
app.post('/api/contact', async (c) => {
  await ub.rateLimitOrThrow('contact', 5, 'minute');
  // …
});
```

Two routes with the same name and period share the count. For two limits, call it twice: 5 a minute, then 100 a day. Call it outside `ub.db.transaction`: it counts on a connection of its own.

The logins and signups have [their own limits](../auth/login-server.md#limits-per-address), in `unobase.yaml`. No limit stops an attack from many addresses at once: that is the work of what is in front of your backend (Cloudflare, your host).

### A call sent twice: `Idempotency-Key`

A phone loses its network just after the order. The app has an error, and can't know whether the order was placed: sent again, there may be two; not sent, there may be none. A double click does the same. With a key, the app sends it again without a doubt:

```ts
const key = crypto.randomUUID(); // once for this order: when the form opens, not at each click
await client.rpc('place_order', { product_id }, { key });
```

The function has nothing to do for it. The first call runs it; another one with the same key gets the same answer, and the function doesn't run.

- **The key is the `Idempotency-Key` header,** at most 255 characters, so any client can send it. A call without one costs nothing more.
- **Its answer is kept with what it changed,** in the same transaction: both, or neither. A call that failed, or was stopped halfway, kept nothing, so the next one runs.
- **Two at the same moment:** the second waits for the first, and gets its answer.
- **For each user.** Someone else's key is another one. A visitor has none: `400 key_needs_login`, because nothing says that two visitors are the same.
- **For one call.** The same key with other arguments, or for another function, is refused: `422 key_reused`.
- **For a day,** in `ub.call_answers`. The calls that follow delete the older ones.
- **`GET` and `QUERY`** only read, so a key changes nothing for them.

In a route of yours, `ub.db.once` is a [transaction](#custom-endpoints) that does the same. First what the request asks, which must be the same when it is sent again:

```ts
app.post('/api/orders', async (c) => {
  const { productId } = await c.req.json();
  const order = await ub.db.once({ productId }, async (sql) => {
    const [row] = await sql`INSERT INTO public.orders (user_id, product_id) VALUES (ub.user_id(), ${productId}) RETURNING id`;
    await ub.enqueueJob('send_receipt', { order_id: row!.id });
    return row;
  });
  return c.json(order);
});
```

- **Once in a route:** its result is kept as JSON, and given so each time: a `Date` is its text.
- **Only what the transaction does is done once:** its changes, its jobs and its emails. A payment at another service isn't undone when the transaction fails: give that service the same key, most take one.

A [job](../features/jobs.md#one-job-per-key) has a key of its own.

### Arguments and results

PostgreSQL reads the arguments' values, and writes the result. An argument takes the JSON of its type:

| Its type | In JSON |
|---|---|
| `text`, a date, a time, `uuid`, an enum… | A string |
| `integer`, `numeric`… | A number, or its text: `"9007199254740993.1"` stays exact |
| `boolean` | `true`, `false` |
| A list: `text[]`, `integer[][]` | An array, of arrays for `[][]` |
| A composite type | An object of its fields; a missing one is `NULL` |
| `json`, `jsonb` | Anything |
| A domain | As the type under it |

- **`null` is `NULL`,** whatever the type. An argument left out has its SQL default.
- **Another JSON type** answers `400 invalid_input`, naming the value: `{"name": ["Ada"]}` → `name must be string`, or `lines.0.quantity must be number`. So does a value PostgreSQL can't read, with its message: `height: invalid input syntax for type integer: "tall"`.
- **An unknown or a missing argument** answers `400` (`unknown_argument`, `missing_argument`), an unknown function `404`.
- **The result:** a row → an object, or `null` when there is none; `SETOF` → an array, of values for a simple type (`SETOF integer`); `RETURNS TABLE (…)` → an array of objects of its columns, even of a single one; a scalar → its value; `void` → `204`.

### How long a function may run

At most the backend's `function-timeout-seconds` (30 in a new project): past it, PostgreSQL stops the function, which changed nothing, and the call answers `504 timeout`. The backend's log names the function, and those that take more than 2 seconds. Slow calls hold the connections of `db.pool-size`: when none is free for 10 seconds, the others answer `503 unavailable` ([under load](../deploy/README.md#under-load)).

- **When the caller leaves** (a closed tab, an aborted `fetch`), the function is stopped too.
- **Longer work** is a [background job](../features/jobs.md), which has no such limit.
- **Your own routes:** each query of `db.transaction` has the same limit, with the same `504 timeout`. `SET LOCAL statement_timeout = '5min'` in the transaction gives its queries another one. When the caller leaves, the query of a `GET` or a `QUERY` is stopped; a `POST`, a `PUT`, a `PATCH` or a `DELETE` goes on to its end, as your code may have done a part of it elsewhere (a payment). `ub.db.asSystem` has no limit.

### What is exposed

The functions of the `fn` schema. Not exposed (logged as a warning): overloaded function names, unnamed / `OUT` / `INOUT` / `VARIADIC` arguments, arguments of a pseudo-type (`anyelement`), functions returning `trigger` or another pseudo-type, functions that can't answer any of the methods of their `@method`, functions whose `@rate-limit` isn't one. `/api/rpc`, `ub.db.fn`, `/api/docs` and [`unobase types`](../database/types.md) have the same ones. `RETURNS TABLE (…)` is exposed: a few columns without a type of their own (no migration needed).

`/api/rpc` is only for these functions. In TypeScript, write a [route of your own](#custom-endpoints), at another address: from the start, or later, to [rewrite a SQL function in Node](sql-to-node.md).

Background jobs run inside the backend, on every instance (see [jobs.md](../features/jobs.md)), and so do emails: SQL calls `ub.send_email()`, the backend sends over SMTP (see [email.md](../features/email.md)).

- **Access rules:** signup, login, logout, the email-link endpoints, public files, health, the `@public` functions, your `publicRoutes` and your [public channels](../features/realtime.md#public-channels) are open ([who may call](#who-may-call-public)); everything else needs a login (401 otherwise).
- **Exposed functions** are read from the catalog when the backend starts, which lists them in its log. In dev mode, at most once a second, the backend looks at the latest entries of the migration history tables and reloads the list if a migration ran, so new and changed functions are exposed after `migrate` or `db-reset` without a restart. Otherwise the list is read once. See [Dev mode and environment](configuration.md#dev-mode-and-environment).
- **Request bodies:** at most the backend's `max-body-size-kb`, else a 413 `payload_too_large`: for the SQL functions, the logins and every other endpoint of the framework. Your own routes have [your framework's limit](#request-handling). No more than that is kept in memory, whatever is sent. Where a login is needed, a visitor gets the 401 first.
- **Uploads:** at most `storage.max-file-size-mb` MB (413 above), of the types `storage.allowed-types` lists (415 otherwise) ([storage.md](../features/storage.md#limits)).
- An unknown path answers 404 `{"error": "not_found"}`: among the framework's paths, and among your app's once its adapter's handler is installed ([frameworks](#native-startup)). In NestJS, your app's unknown paths keep Nest's 404.

### SQL errors

They are HTTP errors, with their message (`{"error", "message"}`), from `/api/rpc` and from your own routes, through your adapter's error handler ([frameworks](#native-startup)) or the NestJS module:

| In SQL | SQLSTATE | Response |
|---|---|---|
| `RAISE EXCEPTION 'The title is too short'` | `P0001` | 400 `function_error` |
| `RAISE EXCEPTION 'No ticket %', id USING ERRCODE = 'P0002'`, or `SELECT … INTO STRICT` without a row | `P0002` | 404 `not_found` |
| `PERFORM ub.has_role_or_throw('admin')` without the [role](../auth/authentication.md#roles), `RAISE EXCEPTION … USING ERRCODE = '42501'`, row-level security, a missing privilege | `42501` | 403 `forbidden` |
| A unique constraint: the value is already there | `23505` | 409 `conflict` |
| An exclusion constraint: the value overlaps another (two bookings of the same slot) | `23P01` | 409 `conflict` |
| Another constraint (not null, foreign key, check), or bad data (`'x'` for a uuid), but not a division by zero | `23…`, `22…` | 400 `invalid_input` |
| `RAISE EXCEPTION 'Out of stock' USING ERRCODE = 'SH001'` | your own | 400 `SH001`, the code itself |
| A function called at `/api/rpc` runs [too long](#how-long-a-function-may-run) | | 504 `timeout`, logged |
| Anything else: a bug in the SQL (a division by zero), a deadlock | | 500 `internal_error`, logged. The message only in dev mode |

**Your own codes** let a frontend tell your errors apart without reading the message. A code is five digits or capital letters. Start yours with a letter from I to Z (the SQL standard keeps A to H for itself), and check that PostgreSQL doesn't use its first two characters ([its list](https://www.postgresql.org/docs/current/errcodes-appendix.html)): `SH001` works, `P0010` and `XX001` stay a 500.

A constraint's error also has its name, `{"error": "conflict", "message": …, "constraint": "projects_name_key"}`, so a frontend can say which value is taken without reading the message ([client.md](client.md)). Name the constraints it checks: `name text CONSTRAINT projects_name_key UNIQUE`. Not null has none: PostgreSQL only names the column, in the message. Its `DETAIL` is never sent: it may hold the whole row.

### The error a user tells you about: `requestId`

In production, a bug answers `Internal error` and nothing else, on purpose: the cause is in the log. So that you find the line of the user who writes to you, each request has a number, in its answer and in the log:

```text
Unobase: POST /api/rpc/place_order failed (request 6f1b2f3e9a04): PostgresError: …
```

The app shows it ([`requestId`](client.md#something-went-wrong-requestid)), and you search the log for it.

- **Every answer** has it in the `X-Request-Id` header, your routes' too. The body has it in `requestId` only when the log says more than the answer: a 500, or a 504.
- **In your own lines:** `ub.requestId()`, in a route and in what it calls. It is null in a job and in a script, so a logger can always ask.

  ```ts
  console.warn(`No stock left for ${product} (request ${ub.requestId()})`);
  ```
- **Your proxy's number** is used when it sends one in `X-Request-Id`: 8 to 128 letters, digits and `. _ : + / = -`. Any client can send one too, so it helps to search, and proves nothing.
- **In NestJS,** your bugs are logged and answered by Nest: put `ub.requestId()` in your logger. The answer has the header.
- **With [OpenTelemetry](../deploy/opentelemetry.md),** the request's span has it, `unobase.request.id`: the number leads to the trace.

### Custom endpoints

The [native startup](#native-startup) examples use the same request API as the demo in `projects/demo/backend/src/main.ts`. After installing the Hono middleware, add application routes in Hono.

```ts
app.get('/api/project-stats', async (c) => {
  const [stats] = await ub.db.transaction(sql =>
    sql`SELECT count(*) AS count FROM public.projects WHERE owner_id = ub.user_id()`,
  );
  return c.json({ projectCount: Number(stats!.count) });
});
```

- **`ub.db.transaction(work)`** runs `work` in one transaction, as whoever is calling: SQL receives the user's ID, two-factor status and external roles. In a route of [`publicRoutes`](#your-routes-publicroutes), a visitor's `ub.user_id()` is `NULL`, as in a `@public` function.
- **One inside another is part of it,** so a service can call another one: what they change is kept or undone together. An error of the inner one, if you catch it, undoes only the inner one's changes. Inside a transaction, query with the `sql` it gives.
- **`ub.db.asSystem(work)`** is only for explicitly privileged work. Run it before or after a request's transaction: inside it, it is refused, as it would wait for a second connection while holding the first, and the backend would stop once every connection waits. Its queries have no time limit, unless you give one: `asSystem(work, { timeoutSeconds: 30, signal: c.req.raw.signal })` also stops them when the caller leaves.
- **`OrThrow` stops the request.** `ub.getCurrentUserOrThrow()` gives the logged-in user, or a 401. `ub.hasRoleOrThrow('admin')` lets only this [role](../auth/authentication.md#roles) through, or a 401 or 403. Without it, they only answer: `ub.getCurrentUser()` is null for a visitor, `ub.hasRole('admin')` is true or false. It is the same `ub` in every framework ([below](#ub-in-node)).
- **Check what a route receives:** nothing does it for you, and a TypeScript type checks nothing when the code runs. Use what you know: [zod](https://zod.dev) in Hono or Express, a JSON schema on the route in Fastify, a `ValidationPipe` in NestJS. An `ApiError` gives the client the same `{"error", "message"}` as the framework's routes:

  ```ts
  const Note = z.object({ text: z.string().min(1) });

  app.post('/api/notes', async (c) => {
    const note = Note.safeParse(await c.req.json());
    if (!note.success) throw ApiError.badRequest('invalid_input', z.prettifyError(note.error));
    // note.data.text
  });
  ```
- **Its type in the frontend:** `client.get<ProjectStats>('/api/project-stats')` ([client.md](client.md#your-own-routes)).

### `ub` in Node

`mountUnobase` gives you `ub`: `app.ub` in Fastify, an injected `Unobase` in [NestJS](#nestjs). It has the names of SQL's `ub`, written as TypeScript does, with the same arguments in the same order.

| In SQL | In Node |
|---|---|
| `ub.user_id()` | `ub.getCurrentUser()`, null for a visitor; `ub.getCurrentUserOrThrow()`, or a 401 |
| `ub.is_authenticated()`, `ub.is_anonymous()` | `ub.isAuthenticated()`, `ub.isAnonymous()` |
| `ub.has_role('admin')`, `ub.has_role_or_throw('admin')` | `ub.hasRole('admin')`, `ub.hasRoleOrThrow('admin')` |
| `ub.two_factor()` | `ub.twoFactor()` |
| | `ub.requestId()`: the request's number, for your lines in the log ([above](#the-error-a-user-tells-you-about-requestid)) |
| `ub.claim_upload(id, bucket, application_owned)`, `ub.public_path(id)`, `ub.thumbnail_path(id)` | `ub.claimUpload(id, bucket, applicationOwned)`, `ub.publicPath(id)`, `ub.thumbnailPath(id)` ([storage](../features/storage.md#logical-buckets)) |
| `ub.temporary_url(id, seconds)` | `ub.temporaryUrl(id, seconds)` ([links to private files](../features/storage.md#temporary-links)) |
| `ub.public_url(id)`, `ub.thumbnail_url(id)` | `ub.publicUrl(id)`, `ub.thumbnailUrl(id)` ([displaying images](../features/storage.md#example-a-profile-picture)) |
| `ub.user_locale(id)` | `ub.userLocale(id)` ([translations](../features/translations.md#the-users-locale)) |
| `ub.send_email(…)`, `ub.send_email_to_user(…)` | `ub.sendEmail(…)`, `ub.sendEmailToUser(…)` ([emails](../features/email.md#sending-from-node)) |
| `ub.send_template(…)`, `ub.send_template_to_user(…)` | `ub.sendTemplate(…)`, `ub.sendTemplateToUser(…)` ([your templates](../features/email.md#custom-emails)) |
| `ub.send_push(…)` | `ub.sendPush(…)` ([push notifications](../features/push.md#sending)) |
| `ub.enqueue_job(…)` | `ub.enqueueJob(kind, payload, { runAt, uniqueKey, maxAttempts, urgent })` ([jobs](../features/jobs.md#enqueue-from-node)) |
| `ub.publish(…)`, `ub.notify_user(…)` | `ub.publish(…)`, `ub.notifyUser(…)` ([realtime](../features/realtime.md#saved-or-not)) |
| `ub.broadcast(…)`, `ub.recheck_channel(…)` | `ub.broadcast(…)`, `ub.recheckChannel(…)` ([realtime](../features/realtime.md#sending-from-the-backend)) |
| `ub.schedule_job(…)`, `ub.unschedule_job(…)` | `ub.scheduleJob(…)`, `ub.unscheduleJob(…)` |
| `ub.row_history(table, key)`, `ub.impersonated_by()` | `ub.rowHistory(table, key)`, `ub.impersonatedBy()` ([audit log](../database/audit-log.md)) |
| `ub.grant_role(…)`, `ub.revoke_role(…)` | `ub.grantRole(…)`, `ub.revokeRole(…)` |
| | `ub.db.once(args, work)`: a transaction that a request sent twice runs once ([above](#a-call-sent-twice-idempotency-key)) |
| `fn.create_project('Website')`, a function of yours | `ub.db.fn.create_project({ project_name: 'Website' })` ([below](#your-sql-functions-ubdbfn)) |

```ts
app.post('/api/orders', async (c) => {
  const user = ub.getCurrentUserOrThrow();
  await ub.db.transaction(async (sql) => {
    await sql`INSERT INTO public.orders (user_id) VALUES (${user.id})`;
    await ub.sendEmailToUser(user.id, 'Your order', 'Thank you!');
  });
  return c.json({ ok: true });
});
```

- **It knows who is calling,** in a route and in everything the route calls and awaits: a service in another file takes `ub: Unobase` (the type is in `@unobase/core`), not the request. In a [job](../features/jobs.md#handlers), it runs as who the job runs as.
- **Inside a transaction, a function is part of it:** the email leaves with the order, or not at all. On its own, it is its own transaction.
- **A wrong argument** is PostgreSQL's error, with its message: a 400 in a route. TypeScript checks the types before.
- **Schedules and roles are the application's:** those four functions run as it, whoever is calling. In a route, check first: `ub.hasRoleOrThrow('admin')`.
- **Outside a request and a job** (a script, the startup), nobody is calling, and `ub` says so instead of guessing. Say that the application does it: `await ub.db.asSystem(() => ub.sendEmail(…))`. `ub.broadcast` and `ub.recheckChannel` work anywhere.
- **A callback that a library keeps for later** (an event of a connection your requests share) isn't in your request either: read `ub.getCurrentUser()` before.

### Your SQL functions: `ub.db.fn`

Your backend calls the functions of `fn` straight in the database, without HTTP, with the arguments and the results `client.rpc` has in your app:

```ts
const project = await ub.db.fn.create_project({ project_name: 'Website' });
project.created_at; // '2026-12-26T09:12:40.038123+00:00'
```

For its types, give the ones `unobase types` writes ([types.md](../database/types.md)), once, in `main.ts` for example:

```ts
import type { Database } from '../../shared/types.ts';

declare module '@unobase/core' {
  interface ProjectTypes {
    database: Database;
  }
}
```

Your type check then finds an unknown function, a missing argument or a wrong one, wherever there is a `ub`: routes, services, jobs, realtime, in every framework. Without these lines, `ub.db.fn` takes any name, and nothing is checked before it runs.

- **As the caller,** like `ub.db.transaction`, and part of it when called inside. In `ub.db.asSystem`, as the application.
- **Your route decides who may call it.** `@public`, `@method`, `@max-body-size-kb` and `@rate-limit` are for `/api/rpc`: on a route of [`publicRoutes`](#your-routes-publicroutes), a visitor reaches a function without `@public` too.
- **Its errors are those of `/api/rpc`:** a wrong argument is a 400, and what the function raises keeps [its status](#sql-errors). A function that doesn't exist is a mistake in your code: a 500, and the log names it.
- **It needs the `rpc()` feature,** and calls the functions `/api/rpc` exposes. For any other SQL, write the query.

### Typed queries: `types`

Your backend's own queries (`ub.db.transaction`) read the project's tables. `unobase types` writes their TypeScript types, the same the frontend uses ([types.md](../database/types.md)):

```ts
import type { Tables } from '../../shared/types.ts';

const [project] = await ub.db.transaction((sql) => sql<Pick<Tables<'projects'>, 'id' | 'name'>[]>`SELECT id, name FROM public.projects …`);
```

- **Every table, view, composite type and enum,** as core's pool gives them: dates and times are texts, `bigint` and `numeric` numbers; the columns keep their SQL names (`created_at`).
- **Kept up to date:** run it again after `unobase migrate`; `unobase types --check` fails when a file is out of date (CI). With Nx: `<project>-unobase:types` and `types-check`.

## Technology

| Need | Choice | Why |
|---|---|---|
| HTTP | **The project's choice: Hono, Express, Fastify or NestJS** ([Frameworks](#frameworks)); the features need none of them | The features' routes are on web-standard `Request`/`Response`, with a small router and cookies of core's: no framework in the features' dependencies. Hono is the default (very small, web-standard itself). |
| TypeScript | **Run directly by Node 26** (type stripping) in this repository | No build step for the apps. Types are checked with `tsc --noEmit` in CI. The npm package is compiled to `dist/` when it is published ([cli.md](cli.md#publishing)), because Node doesn't run TypeScript from `node_modules`. |
| PostgreSQL | **`postgres`** (postgres.js) | No dependencies, fast, easy transactions, safe SQL templates |
| Authentication | **Better Auth** (`better-auth`, the builder's version, [Versions](#versions)) | Users, passwords (scrypt), sessions, social login, passkeys and two-factor, in `ub` ([better-auth.md](../auth/better-auth.md)) |
| S3 | **`aws4fetch`** | Very small. The full AWS SDK is heavy for three operations (put, get, delete). |
| Migration check (tests) | **`node:zlib` `crc32`** | Built in, no dependency |

**Why Node:** a Node server needs much less memory than a JVM (~50–80 MB at idle, against ~250–400 MB), starts in under a second, and fits the cheapest instances and plans. **In production, the server only runs Node**: Flyway, which needs Java, runs in GitHub Actions before each deploy, never on the production server ([migrations.md](../database/migrations.md)).

Because TypeScript runs directly, only syntax that can simply be removed is allowed: no `enum`, no `namespace`, no constructor parameter properties. The compiler setting `erasableSyntaxOnly` enforces this. Imports name the `.ts` file (`./config.ts`).

## Features

The backend is made of **features**, each an npm package, so that a backend brings only the code and the dependencies it uses ([architecture.md](../contributing/architecture.md#the-backend-split-into-packages-with-an-adapter-per-framework)): `@unobase/core` (always), then `auth`, `rpc`, `storage`, `realtime`, `jobs`, `email` (needs `jobs`), `openapi` (needs `rpc`) and `admin`. A backend imports the features it uses, and installs only their packages:

```ts
import { serve } from '@hono/node-server';
import { auth } from '@unobase/auth';
import { mountUnobase, unobaseErrorHandler, unobaseNotFoundHandler } from '@unobase/hono';
import { jobs } from '@unobase/jobs';
import { rpc } from '@unobase/rpc';
import { Hono } from 'hono';

const app = new Hono();
const ub = await mountUnobase(app, {
  features: [auth(), rpc(), jobs({ handlers: { announce: async (job) => console.log(job.payload) } })],
});
app.onError(unobaseErrorHandler(ub));
app.notFound(unobaseNotFoundHandler());
app.get('/api/hello', (c) => c.json({ hello: ub.getCurrentUserOrThrow().email }));

await ub.start();
const server = serve({ fetch: app.fetch, port: ub.config.port }); // then the lines of "Stopping"
```

- **`ub`** has what every feature made: `db`, `config`, `jobs`, `storage`, `functions`, `email`, `realtime`, `auth`. A field is there when its feature is.
- **A misspelled option is refused** when the backend starts (`createUnobase: unknown option "feature"`), in `jobs({ … })` and `admin({ … })` too: Node doesn't check types, and a backend that lost its features would be open to everyone.
- **Without `auth`:** no login, every request is anonymous; the access rule (login required except on open paths) is off: the SQL functions and the project's routes decide.
- **The example projects** use every feature: demo, accounts and shop in Hono, helpdesk in Fastify, partner in Express. The backend's tests start it with every feature too, in Hono (`start()` of `@unobase/testing`, `framework/packages/testing`).

## Frameworks

### Native startup

Keep your application's `listen()`, routing and dependency injection. Install Unobase before application routes and body parsers. A route added before it would run without it, and a body parser would leave its routes an empty body: the backend refuses to start and names the one to move. The Hono, Express and Fastify adapters have an error handler and a not-found handler that answer like the framework's routes: install them, or your framework answers your routes' errors in its own format (an HTML page in Express, with the stack trace outside production). The examples below assume the generated [backend settings](#its-settings-configyaml) and these imports.

```ts
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
```

**Hono:** add routes directly or mount a sub-app.

```ts
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { mountUnobase, roleGuard, unobaseErrorHandler, unobaseNotFoundHandler } from '@unobase/hono';

const app = new Hono();
const ub = await mountUnobase(app, { features: [auth(), rpc()] });
app.onError(unobaseErrorHandler(ub));
app.notFound(unobaseNotFoundHandler());
const orders = new Hono();
orders.get('/', roleGuard('admin'), async c => {
  const rows = await ub.db.fn.all_orders();
  return c.json(rows);
});
app.route('/orders', orders);
await ub.start();
const server = serve({ fetch: app.fetch, port: ub.config.port });
```

**Express:** add routes to the app or to an `express.Router`.

```ts
import express from 'express';
import { mountUnobase, roleGuard, unobaseErrorHandler, unobaseNotFoundHandler } from '@unobase/express';

const app = express();
const ub = await mountUnobase(app, { features: [auth(), rpc()] });
app.use(express.json());
const orders = express.Router();
orders.get('/', roleGuard('admin'), async (_req, res) => {
  const rows = await ub.db.fn.all_orders();
  res.json(rows);
});
app.use('/orders', orders);
app.use(unobaseNotFoundHandler()); // last: after the routes
app.use(unobaseErrorHandler(ub));
await ub.start();
const server = app.listen(ub.config.port);
```

Call `ub.start()` after registering routes so Unobase can check them and `publicRoutes`, those of an `express.Router` included. Until then every request gets a 503, and the log says why. A route on an address the framework answers (`/api/rpc/hello`, `/api/health`) would never run: it stops the startup, with its name. Add the lines of [Stopping](#stopping) after both examples.

**Realtime on Hono or Express** needs the HTTP server for WebSocket upgrades. Create it before listening. Replace the last two lines of either example with these lines, importing `createServer` from `node:http`. For Hono use `createServer(getRequestListener(app.fetch))` with `getRequestListener` from `@hono/node-server`.

```ts
const server = createServer(app); // Express
await ub.start(server);
server.listen(ub.config.port);
```

**Fastify** uses a plugin. Registration must finish before routes are added. Fastify starts Unobase in `onReady` and shuts it down with `app.close()`, including realtime.

```ts
import Fastify from 'fastify';
import { roleGuard, unobaseErrorHandler, unobaseNotFoundHandler, unobasePlugin } from '@unobase/fastify';

const app = Fastify();
await app.register(unobasePlugin, { features: [auth(), rpc()] });
const { ub } = app;
app.setErrorHandler(unobaseErrorHandler(ub));
app.setNotFoundHandler(unobaseNotFoundHandler());
await app.register(async orders => {
  orders.get('/', { preHandler: roleGuard('admin') }, () => ub.db.fn.all_orders());
}, { prefix: '/orders' });
await app.listen({ port: ub.config.port });
```

**Request identity.** The examples use the shop's `fn.all_orders()`. `ub` knows who is calling in each request ([`ub` in Node](#ub-in-node)), and each `ub.db.fn` and `ub.db.transaction` runs as them, a visitor in a route of `publicRoutes` ([custom endpoints](#custom-endpoints)). Keep related statements in one callback for atomicity. A service can take `ub: Unobase`, from `@unobase/core`, without importing a web framework.

**Lifecycle.** Pass options directly to the framework integration. It creates one runtime per app. The host handles process signals. Unobase answers errors from its own endpoints; your routes' errors and unknown paths get the same JSON through the adapter's handlers: `unobaseErrorHandler` and `unobaseNotFoundHandler`. The NestJS module answers `ApiError` and PostgreSQL errors itself, and leaves the others to Nest.

| Thrown in your route | The answer of `unobaseErrorHandler` |
|---|---|
| `ApiError` | Its status, code and message |
| PostgreSQL's | As in `/api/rpc` ([SQL errors](#sql-errors)); a query over [its time](#how-long-a-function-may-run): 504 `timeout`, and the log has the query |
| Your framework's or a package's, with a 4xx status: a body that isn't JSON (400), too large (413), a missing file (404) | The same status and its message, never a path of the server |
| The same with a 5xx status, 503 for example | The same status, logged. Its message only if it is meant for the caller: Hono's `HTTPException`, `expose: true` |
| Hono's `HTTPException` with its own response (`basicAuth`) | That response |
| Anything else: a bug | 500 `internal_error`, logged, its message only in dev mode |

The errors are written in the console; in Fastify, by the app's logger when it has one (`Fastify({ logger: true })`).

**Workers and scripts.** For a standalone worker, import `createUnobase` from `@unobase/core` and `jobs` from `@unobase/jobs`. Run `const ub = await createUnobase({ features: [jobs()] })`, then `await ub.start()` and `await ub.close()` on shutdown.

### Stopping

A deployment stops the old backend with `SIGTERM`, and as a container's main process Node ignores it unless your code handles it: killed seconds later, with the requests in progress. In Hono and Express:

```ts
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    server.close(() => void ub.close()); // the requests in progress are answered, then the database closes
    void ub.stop();
  });
}
```

`stop()` ends workers and realtime connections, which would keep the server open; `close()` closes the database, once the requests in progress are answered. In Fastify, `process.once(signal, () => void app.close())`: the plugin does the rest. In NestJS, `app.enableShutdownHooks()`.

### Request handling

- **How a request goes:** the adapter hands it to the backend (`backend.handle(request)`): CORS, who is calling, the access rule, then the features' routes. One of them answers (`/api/auth`, `/api/rpc`, `/api/storage`…), or the request is the project's: the adapter puts the CORS headers on its response, and lets the framework route it, while `ub` knows who is calling.
- **Bodies:** the framework's routes read their own body, only when they answer; the project's routes read theirs with the framework as usual. In Express, `mountUnobase(app, options)` comes before the body parsers, but for one of a path of yours (`app.use('/webhook', express.raw(…))`); in Fastify it answers in an `onRequest` hook, before Fastify reads the body.
- **Body limits.** Configure your framework's limit for application routes separately from the backend's `max-body-size-kb`. For example, use `express.json({ limit: ub.config.maxBodySizeKb * 1024 })` after installation. Set `bodyLimit` on Fastify, use `app.useBodyParser` in NestJS, or add Hono's `bodyLimit` middleware.
- **One route with a larger body:** raise your framework's limit for it. In Hono, there is none unless you add one. In Fastify, on the route: `app.post('/api/import', { bodyLimit: 10240 * 1024 }, …)`. In Express, its own parser, before the one for all: `app.use('/api/import', express.json({ limit: 10240 * 1024 }))`. In NestJS on Express use the same line, with `json` from `express`, then `app.useBodyParser('json', …)`: Nest adds no JSON parser of its own once there is one, and your other routes would get no JSON body.
- **CORS:** your [apps](configuration.md#the-apps)' addresses are allowed on your routes too, with nothing to add. Your framework's own `cors()` may stay for a part of them: each header is sent once, Unobase's for an origin it allows.
- **Express and Fastify** run on Node's HTTP server: core turns their requests into standard ones and writes the standard responses back, streaming (`toRequest`, `sendResponse`). Hono's requests are standard already.
- **Tests:** one scenario across all four integrations (`frameworkTests()` of `@unobase/testing`: signup, the user in a project route, its body, a replaced function, errors, CORS, a file, realtime), run by `framework/packages/{hono,express,fastify,nestjs}/test`. The native startup tests in `framework/packages/nestjs/test/native.it.ts` run all four frameworks with concurrent SQL transactions. The company's E2E tests run helpdesk in Fastify and partner in Express; CI also starts a builder's backend in a new project (`tools/builder-backend.ts`, Hono), with every feature and with `rpc` only.

### NestJS

**NestJS** can run Unobase directly on Node’s HTTP server. The example uses [Nest’s Node adapter](https://docs.nestjs.com/techniques/performance#node-adapter). Install the adapter for your chosen platform along with the module and the features you use.

```bash
npm install @unobase/nestjs @unobase/core @unobase/auth @unobase/rpc @nestjs/common @nestjs/core @nestjs/platform-node reflect-metadata rxjs
```

Import `UnobaseModule.forRoot(options)` once in the root module. Nest manages startup and shutdown. Unobase middleware runs before Nest parses request bodies, and controllers and services inject `Unobase`, the [`ub`](#ub-in-node) of the other frameworks.

```ts
import { Controller, Get, Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NodeAdapter } from '@nestjs/platform-node';
import { auth } from '@unobase/auth';
import { rpc } from '@unobase/rpc';
import { CurrentUser, Roles, Unobase, UnobaseModule } from '@unobase/nestjs';

@Injectable()
class OrdersService {
  constructor(private readonly ub: Unobase) {}

  list() {
    return this.ub.db.fn.all_orders();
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
  me(@CurrentUser() user: CurrentUser) {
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
  const app = await NestFactory.create(AppModule, new NodeAdapter());
  app.enableShutdownHooks();
  await app.listen(3000);
}
void bootstrap();
```

`@Roles()` includes the guard and requires every listed role. `@CurrentUser()` requires a login. The module answers an `ApiError` and a PostgreSQL error as in `/api/rpc` (`{"error", "message"}`), on the three platforms. Your own exception filters get them as Nest's `HttpException`, with the same status and answer, the original in its `cause`. Everything else stays Nest's: its exceptions, a `ValidationPipe`'s messages, unknown paths and bugs. `Unobase` is a singleton, injected in any module. Nest guards, pipes and interceptors apply to controllers. SQL endpoints run in middleware and use the [RPC access rule](#who-may-call-public). Call `await app.close()` when testing.

Use the NestJS TypeScript compiler settings for decorators and emitted metadata.

#### Choosing a NestJS HTTP adapter

Use the same module, controllers and providers on all three platforms. Choose the HTTP adapter when bootstrapping Nest.

| HTTP server | Install | Bootstrap |
| --- | --- | --- |
| Native Node HTTP | `@nestjs/platform-node` | `NestFactory.create(AppModule, new NodeAdapter())` |
| Express | `@nestjs/platform-express` | `NestFactory.create(AppModule)` |
| Fastify | `@nestjs/platform-fastify` | `NestFactory.create(AppModule, new FastifyAdapter())` |

Import `NodeAdapter` or `FastifyAdapter` from its platform package. NestJS 12 defaults to Express when the adapter argument is omitted. Pass `new NodeAdapter()` explicitly to run without Express or Fastify. Match the platform package version to your NestJS version.

## Versions

**What a version promises your backend:** `@unobase/core`'s names (`createUnobase`, `ApiError`, `ConfigError`, and the types `Unobase`, `CurrentUser`, `FeatureContext`, `UnobaseOptions`, `Feature`, `Db`, `UnobaseConfig`…), the features' and the adapters' exports, and the HTTP API. `@unobase/core/internal` is the framework's own packages' (the router, cookies, tokens, migrations the features are written with): released with them, it changes in any version. Your backend never imports it.

**The versions of the libraries are the builder's:** security fixes without waiting for a release of ours, and the same versions as their other projects.

- **The @unobase packages fix none.** Every library a package uses is a **peer dependency**, at least the version we test with, without an upper bound: `postgres >=4.3.0` (core), `better-auth >=1.7.32` and its plugins, `jose`, `kysely-postgres-js` (auth), `aws4fetch` (storage), `ws` (realtime), `nodemailer` (email), `web-push` (push), `yaml` and `ajv` (openapi), the framework (the adapters). It is installed once, at the backend's version.
- **Your backend lists them**, in its `package.json` (or your monorepo's root, or its catalog: your choice). npm, pnpm and Bun install a package's missing peer dependencies themselves, at their newest version; Yarn doesn't (it warns): add them. The versions we test are the least each package accepts (`npm view @unobase/auth peerDependencies`).
- **Between the @unobase packages:** `^` their version. Upgrade them together ([upgrading](#upgrading)).
- **This repository:** its root `package.json` lists every library, at the version we test with. The examples' backends list everything they use at `*`; their `@unobase/*` packages are the repository's workspaces.
- **What we test:** the versions in the repository's lockfile. A version past them is the builder's choice: a new minor version of Better Auth may expect tables the framework's migrations don't have yet ([better-auth.md](../auth/better-auth.md)).

### Upgrading

1. **Read the [changelog](../../CHANGELOG.md)**, from your version to the new one: what to change in your SQL, your code and `unobase.yaml`.
2. **Install every `@unobase/*` package at the new version, all at once**, the frontend's client too: they are released together, with one version. If one stays behind (0.12 beside 0.13), npm keeps two versions of `@unobase/core` and says nothing: `npm ls @unobase/core` should show only one.
3. **`npx unobase migrate`:** the framework's new SQL, then yours. Before 1.0, a version may need a new database instead, and the changelog says so ([why](../database/migrations.md#the-frameworks-sql)): locally `npx unobase db-reset`, **which deletes the data** (the database and the files), then `npx unobase up`.
4. **`npx unobase backend-config`, `npx unobase build`, then `npx unobase types`**, your type check and your tests.

In production, your [deploy workflow](../deploy/README.md) migrates the database, then deploys the backend and the frontend.

## Layout

The framework's packages, and a small app in each project.

```text
framework/packages/core/         @unobase/core: settings, database, request user, createUnobase() with the features, the HTTP layer
framework/packages/<feature>/      @unobase/<feature>: auth, rpc, storage, realtime, jobs, email, push, openapi, admin
framework/packages/<framework>/  @unobase/<framework>: the adapters, hono, express, fastify, nestjs
projects/demo/backend/           the demo app: the backend in a Hono app, plus custom routes
```

- **npm workspaces**, like the client: the demo uses the local framework code.
- **Nx targets:** each package (`core`, `auth`…, `hono`…): `typecheck`, and where it has tests, `test` (unit tests, no Docker) and `integration-test` (real PostgreSQL, Flyway, Mailpit and RustFS, needs Docker). The tests share `@unobase/testing` (`framework/packages/testing`, never published): `startDatabase()` (the database) and `start()` (the backend with every feature). `demo-backend` (the app): `serve` and `dev` (Node `--watch`, reloads on changes to the app or the framework; `backend-config` first), `typecheck`.
- **No image:** the backend runs with Node on the machine (`nx serve`, `nx dev`); a deployment builds its own ([deployment.md](../deploy/README.md)).

## Database conventions

| What | Rule |
|---|---|
| **Passwords and sessions** | Better Auth's, in `ub` ([authentication.md](../auth/authentication.md#auth-tables)). Session tokens are read from `Authorization: Bearer` first, then the session cookie (`unobase_session`). |
| **The caller's role** | Each request runs in a transaction with the role `ub_caller`, and `app.user_id` when logged in, both set by `set_config(…, true)`. |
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

Callbacks (`framework/packages/core/sql/callbacks`) are not migrations and are not checked. It also refuses to start if a table exists in `fn`.
