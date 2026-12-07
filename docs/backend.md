# Backend

> Status: built. Code: `framework/packages/core` and the pieces (`framework/packages/auth`, `rpc`, `storage`, `realtime`, `jobs`, `email`, `openapi`, `admin`), each an npm package (`@unobase/core`, `@unobase/auth`…); the demo's app is `projects/demo/backend`. Ready to publish to npm with the `unobase` command ([cli.md](cli.md#publishing)); not yet: production deployment.

See also: [architecture.md](architecture.md) · [database-structure.md](database-structure.md) · [migrations.md](migrations.md)

`backend` is the app every request goes through (see [Access rule](architecture.md#access-rule)). It is the only component that holds database credentials. It runs on **Node**.

> A Java backend (Spring Boot) existed until 2026-12-06, with the same API. It was removed to build new features once, in Node; it is in the git history (before the commit that removed it) if it is ever needed again.

## Endpoints

`backend` serves two kinds of endpoints:

1. **Auto-exposed SQL functions (default).** Out of the box, `backend` exposes SQL functions from `db/functions/` as HTTP endpoints, with no code to write. Only functions in the **`public`** schema are exposed; every other schema is private (see [Postgres schemas](database-structure.md#postgres-schemas)).
2. **Custom endpoints (optional).** The developer can add their own endpoints for anything a SQL function is not suited to (e.g. webhooks, emails, payments).

### Endpoints provided by the framework

| Endpoint | Purpose |
|---|---|
| `POST /rpc/<name>` | Call `public.<name>` — body: JSON object of named arguments, e.g. `{"project_name": "Website"}` |
| `/auth/*` | Signup, login, logout, current user (see [authentication.md](authentication.md)) |
| `/storage/files`, `/storage/public` | Private and public files (see [storage.md](storage.md)) |
| `GET /realtime/events`, `GET /realtime/socket` | Events over SSE, live channels over WebSocket (see [realtime.md](realtime.md)) |
| `GET /openapi.json`, `GET /docs` | The API spec and Swagger UI, in dev mode only (see [openapi.md](openapi.md)) |
| `/actuator/health` | Health check (Spring Boot Actuator's path and body, which deployment tools know) |

**`/rpc` rules:** SQL defaults apply to omitted arguments; unknown or missing arguments → `400`; unknown function → `404`. The result is serialized to JSON by PostgreSQL (a row → object, or `null` when there is none, `SETOF` → array, `RETURNS TABLE (…)` → array of objects of its columns, or of values for one column, scalar → value, `void` → `204`). SQL errors map to HTTP: `42501` (insufficient privilege, e.g. `RAISE ... USING ERRCODE = '42501'`) → `403`; `RAISE EXCEPTION` → `400`; invalid input / constraint violations → `400`.

Not exposed (logged as a warning): overloaded function names, unnamed / `OUT` / `INOUT` / `VARIADIC` arguments, functions returning `trigger` or other pseudo-types. `RETURNS TABLE (…)` is exposed: a few columns without a type of their own (no migration needed).

A function can move to code at any time: a route on the same `/rpc/<name>` path replaces it, and the frontend doesn't notice (see [Moving an RPC function to code](architecture.md#moving-an-rpc-function-to-code)).

Background jobs run inside the backend, on every instance (see [jobs.md](jobs.md)), and so do emails: SQL calls `ub_email.send()`, the backend sends over SMTP (see [email.md](email.md)).

- **Access rules:** signup, login, logout, the email-link endpoints, `/rpc/*` and health are open; everything else, including the project's own routes, needs a session (401 otherwise).
- **Exposed functions** are read from the catalog and cached. In dev mode, at most once a second, the backend looks at the latest entries of the migration history tables and reloads the list if a migration ran, so new and changed functions are exposed after `migrate` without a restart. Otherwise the list is read once. See [Dev mode and environment](configuration.md#dev-mode-and-environment).
- **Uploads:** at most `UB_STORAGE_MAX_FILE_SIZE_MB` (10 MB by default; 413 above), of the types `UB_STORAGE_ALLOWED_TYPES` lists (415 otherwise) ([storage.md](storage.md#limits)).
- An unknown path answers 404 `{"error": "not_found"}`.

### Custom endpoints

The project's app (`projects/demo/backend/src/main.ts`, Hono) creates the backend with the project's local defaults, then adds its routes after the adapter's middleware ([Frameworks](#frameworks)):

```ts
const backend = await createBackend({ defaults: { UB_DB_PORT: '10102' /* … */ }, pieces: [auth(), rpc() /* … */] });
const { db } = backend;
const app = new Hono();
app.use(unobase(backend));
app.get('/custom/project-stats', async (c) => {
  const user = requireUser(c); // 401 without a session; requireRole(c, 'admin') also checks an app role
  const [stats] = await db.asUser(user.id, (sql) => sql`SELECT … FROM private.projects`); // RLS applies
  if (!stats) throw ApiError.notFound('No such project'); // the usual {"error", "message"} answer
  return c.json(stats);
});
await serve(app, backend);
```

- `db.asUser(id, …)` runs as that user (RLS applies); `db.asSystem(…)` runs without a user, as an explicit opt-in.
- `requireUser(c)` gives the logged-in user (401 otherwise), `requireRole(c, 'admin')` also checks an app role (403 otherwise, [roles](authentication.md#roles)). From the adapter's package, on its framework's request: `requireUser(req)` in Express, `requireUser(request)` in Fastify. `sqlOptions(c)` gives `db.asUser` what SQL knows of the session besides its user (two-factor, external roles).
- Describe each custom endpoint in the backend's spec, `openapi.yaml` next to its `src/` (`UB_OPENAPI_FILE`; each backend of a project has its own): it is merged into `/openapi.json`, checked at startup, and typed in the client. In dev mode, the backend warns about routes the spec doesn't describe, and operations it describes that no route answers. See [openapi.md](openapi.md#custom-endpoints-the-projects-own-spec).

## Technology

| Need | Choice | Why |
|---|---|---|
| HTTP | **The project's choice: Hono, Express, Fastify or NestJS** ([Frameworks](#frameworks)); the pieces need none of them | The pieces' routes are on web-standard `Request`/`Response`, with a small router, cookies and Server-Sent Events of core's: no framework in the pieces' dependencies. Hono is the default (very small, web-standard itself). |
| TypeScript | **Run directly by Node 26** (type stripping) in this repository | No build step for the apps. The image is `node:26-alpine` + source + `node_modules`. Types are checked with `tsc --noEmit` in CI. The npm package is compiled to `dist/` when it is published ([cli.md](cli.md#publishing)), because Node doesn't run TypeScript from `node_modules`. |
| PostgreSQL | **`postgres`** (postgres.js) | No dependencies, fast, easy transactions, safe SQL templates |
| Authentication | **Better Auth** (`better-auth`, the builder's version, [Versions](#versions)) | Users, passwords (scrypt), sessions, and later social login, passkeys and two-factor, in `ub_auth` ([better-auth.md](better-auth.md)) |
| S3 | **`aws4fetch`** | Very small. The full AWS SDK is heavy for three operations (put, get, delete). |
| Migration check | **`node:zlib` `crc32`** | Built in, no dependency |

**Why Node:** a Node server needs much less memory than a JVM (~50–80 MB at idle, against ~250–400 MB), starts in under a second, and fits the cheapest instances and plans; its image is ~60–80 MB. **In production, the server only runs Node**: Flyway, which needs Java, runs in GitHub Actions before each deploy, never on the production server ([migrations.md](migrations.md)).

Because TypeScript runs directly, only syntax that can simply be removed is allowed: no `enum`, no `namespace`, no constructor parameter properties. The compiler setting `erasableSyntaxOnly` enforces this. Imports name the `.ts` file (`./config.ts`).

## Pieces

The backend is made of **pieces**, each an npm package, so that a backend brings only the code and the dependencies it uses ([architecture.md](architecture.md#the-backend-split-into-packages-and-a-generator-per-framework)): `@unobase/core` (always), then `auth`, `rpc`, `storage`, `realtime`, `jobs`, `email` (needs `jobs`), `openapi` (needs `rpc`) and `admin`. A project's backend is generated once with the pieces it needs (`unobase new backend --with …`, [cli.md](cli.md#generating-the-backend)), and is then its own code:

```ts
import { createBackend } from '@unobase/core';
import { auth } from '@unobase/auth';
import { requireUser, serve, unobase } from '@unobase/hono';
import { jobs } from '@unobase/jobs';
import { rpc } from '@unobase/rpc';
import { Hono } from 'hono';

const backend = await createBackend({
  defaults: { UB_BACKEND_PORT: '10101' /* … the project's local settings */ },
  pieces: [auth(), rpc(), jobs()],
});
const app = new Hono();
app.use(unobase(backend));
app.get('/custom/hello', (c) => c.json({ hello: requireUser(c).email }));
backend.jobs!.handle('announce', async (job) => console.log(job.payload));
await serve(app, backend);
```

- **`backend`** has what every piece made: `db`, `config`, `jobs`, `store`, `functions`, `mailer`, `realtime`, `live`, `auth`. A field is there when its piece is.
- **Without `auth`:** no login, every request is anonymous; the access rule (login required except on open paths) is off: the SQL functions and the project's routes decide.
- **The example projects** use every piece: demo, accounts and shop in Hono, helpdesk in Fastify, partner in Express. The backend's tests start it with every piece too, in Hono (`start()` of `@unobase/testing`, `framework/packages/testing`).

## Frameworks

The project's backend is an app of its framework: **Hono, Express, Fastify or NestJS** (`unobase new backend --framework hono|express|fastify|nestjs`, Hono by default). The pieces don't depend on any of them (decided 2026-12-07): their routes are written on the web's standard `Request` and `Response`, with a small router, cookies, a body limit and Server-Sent Events from core (`framework/packages/core/src/http/`). Each framework has an **adapter**, `@unobase/<framework>`:

| | Hono | Express | Fastify |
|---|---|---|---|
| First in the app | `app.use(unobase(backend))` | `app.use(unobase(backend))`, before `express.json()` | `await app.register(unobase(backend))` |
| The user in a route | `requireUser(c)` | `requireUser(req)` | `requireUser(request)` |
| Serving | `await serve(app, backend)` | `await serve(app, backend)` | `await serve(app, backend)` |

- **How a request goes:** the adapter hands it to the backend (`backend.handle(request)`): CORS, who is calling, the access rule, then the pieces' routes. One of them answers (`/auth`, `/rpc`, `/storage`…), or the request is the project's: the adapter puts who is calling on the framework's request, the CORS headers on its response, and lets the framework route it.
- **Bodies:** the framework's routes read their own body, only when they answer; the project's routes read theirs with the framework as usual. In Express, `unobase(backend)` comes before the body parsers; in Fastify it answers in an `onRequest` hook, before Fastify reads the body.
- **`serve(app, backend)`** answers errors and unknown paths with the framework's JSON (`{"error", "message"}`; an `ApiError` keeps its status, a PostgreSQL error is mapped like in `/rpc`), lists the app's routes for the backend (a project route on `POST /rpc/<name>` replaces that function; dev mode warns about routes the spec doesn't describe), starts the pieces, listens on `UB_BACKEND_PORT`, then attaches what needs the HTTP server (realtime's WebSockets).
- **Express and Fastify** run on Node's HTTP server: core turns their requests into standard ones and writes the standard responses back, streaming (`toRequest`, `sendResponse`). Hono's requests are standard already.
- **Tests:** one scenario for the three adapters and NestJS (`frameworkTests()` of `@unobase/testing`: signup, the user in a project route, its body, a replaced function, errors, CORS, a file, the events stream), run by `framework/packages/{hono,express,fastify}/test` (NestJS in `express/test/nestjs.it.ts`). The company's E2E tests run helpdesk in Fastify and partner in Express; CI also starts a generated backend in Express, Fastify and NestJS.

### NestJS

**NestJS runs on Express, and uses `@unobase/express`: no adapter of its own** (decided 2026-12-07).

```ts
const { AppModule } = await import('./app.module.ts');
const app = await NestFactory.create(AppModule);
app.use(unobase(backend)); // before Nest's body parsers, which it adds when the app starts
await serve(app, backend);
```

- **In a controller:** `hello(@Req() req: Request) { return requireUser(req).email; }` (with `requireUser` from `@unobase/express`, `import type { Request } from 'express'`).
- **`serve(app, backend)`** recognizes a Nest app: it adds `errorFilter(backend)` as a global exception filter (the framework's JSON for every error: an `ApiError` keeps its status, Nest's own exceptions theirs, `NotFoundException` is `not_found`), starts the app (`init`) so that the backend knows its routes, then listens.
- **No build step, like the other backends.** Node's type stripping doesn't run decorators, nor the type metadata Nest's dependency injection reads. The generated `src/decorators.ts` registers a module hook (`registerHooks`) that compiles the backend's `.ts` files with **SWC** as Node loads them (legacy decorators, `emitDecoratorMetadata`). `main.ts` stays plain TypeScript: it imports `./decorators.ts`, then the decorated files with `await import(…)`, after the hook. `node --watch` restarts on their changes too. The image runs `node src/main.ts`, like the others.
- **Its `tsconfig.json`:** `experimentalDecorators` and `emitDecoratorMetadata`, without `erasableSyntaxOnly` (constructor parameter properties, for injection).
- **Its libraries:** `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express`, `reflect-metadata`, `rxjs` and `@swc/core`, in its `package.json` ([Versions](#versions)).

## Versions

**The versions of the libraries are the builder's** (decided 2026-12-07): security fixes without waiting for a release of ours, and the same versions as their other projects.

- **The @unobase packages fix none.** Every library a package uses is a **peer dependency**, at least the version we test with, without an upper bound: `postgres >=4.2.0` (core), `better-auth >=1.7.29` and its plugins, `jose`, `kysely-postgres-js` (auth), `aws4fetch` (storage), `ws` (realtime), `nodemailer` (email), `yaml` (openapi), the framework (the adapters). It is installed once, at the backend's version.
- **A project is a monorepo, with one version of each library, written once** (workspaces: its backends, later its frontends). `unobase create` writes the backend's `@unobase/*` packages (`^` the release) and their libraries (`^` the tested versions: `LIBRARIES` in `framework/packages/cli/src/backend.ts`, a unit test checks it against the packages' peer dependencies); `unobase new backend` adds what a new backend uses and the project lacks, keeping the versions already there. Where they are written depends on the package manager ([cli.md](cli.md#creating-a-project)):
  - **npm:** in the root `package.json`, and **each backend lists everything it uses at `*`**: npm installs the root's copy for it. The builder changes them at the root like any other dependency (`npm update`, `npm audit fix`, `overrides`).
  - **pnpm and Yarn:** in their **catalog** (`pnpm-workspace.yaml`, `.yarnrc.yml`), and the root and each backend list everything at **`catalog:`**. They resolve a `*` on its own (the newest release, never a prerelease), which would give a backend another copy than the root's: a catalog is their way to one version.
  - The image installs from the project's lockfile, the backend's production dependencies only (`npm ci --omit=dev --workspace <backend>`, `pnpm install --frozen-lockfile --prod --filter <backend>`, `yarn workspaces focus <backend> --production`).
- **Between the @unobase packages:** `^` their version, so that one can be updated without the others.
- **This repository, the same way:** its root `package.json` lists every library, at the version we test with (a unit test checks it against `LIBRARIES`). The examples' backends, and a backend generated in the repository, list everything they use at `*`; their `@unobase/*` packages are the repository's workspaces.
- **What we test:** the versions in the repository's lockfile. A version past them is the builder's choice: a new minor version of Better Auth may expect tables the framework's migrations don't have yet ([better-auth.md](better-auth.md)).

## Layout

The framework's packages, and a small app in each project.

```text
framework/packages/core/         @unobase/core: settings, database, request user, createBackend() with the pieces, the HTTP layer
framework/packages/<piece>/      @unobase/<piece>: auth, rpc, storage, realtime, jobs, email, openapi, admin
framework/packages/<framework>/  @unobase/<framework>: the adapters, hono, express, fastify
projects/demo/backend/           the demo app: the backend in a Hono app, plus custom routes
```

- **npm workspaces**, like the client: the demo uses the local framework code.
- **Nx targets:** each package (`core`, `auth`…, `hono`…): `typecheck`, and where it has tests, `test` (unit tests, no Docker) and `integration-test` (real PostgreSQL, Flyway, Mailpit and RustFS, needs Docker). The tests share `@unobase/testing` (`framework/packages/testing`, never published): `startDatabase()` (the database) and `start()` (the backend with every piece). `demo-backend` (the app): `serve` (Node `--watch`, reloads on changes to the app or the framework), `typecheck`, `docker-build`.
- **Docker image** (`projects/demo/backend/Dockerfile`): `node:26-alpine`, the TypeScript source and only the production dependencies (about 30 packages, under 20 MB with Better Auth). Port 8080, a health check, the storage folder, and a fixed user id (10001).
- **Docker Compose:** the `backend` service builds that image (the `full` profile), after the migrate services.

## Database conventions

| What | Rule |
|---|---|
| **Passwords and sessions** | Better Auth's, in `ub_auth` ([authentication.md](authentication.md#auth-tables)). Session tokens are read from `Authorization: Bearer` first, then the session cookie (`unobase_session`). |
| **Request roles** | Each request runs in a transaction with `SET LOCAL ROLE anon` or `authenticated` and `set_config('app.user_id', …, true)`. |
| **RPC results** | Written as JSON by PostgreSQL, not by the backend. |

## Startup check rules

The backend checks at startup that the database is up to date, and refuses to start otherwise ([migrations.md](migrations.md#startup-check)). It compares the SQL files with Flyway's history tables, read-only, using Flyway's checksum: CRC32 of the file's lines without their line endings, with a byte order mark at the start removed (the CRC32 of the text with every `\r` and `\n` removed, as a signed 32-bit integer). Unit tests pin values computed by Flyway 13.13 itself; an integration test compares with the checksums Flyway stored, for every file. It applies the rules of Flyway's `validate` with its default settings (`framework/packages/core/src/migrations/check.ts`):

| Found | Result |
|---|---|
| A `V` script not in the history (even below the latest applied version) | Pending migration |
| A `V` script whose checksum or description differs from the applied one | Edited migration |
| An `R` script never applied, or whose last successful run has another checksum | Pending change |
| An applied script (`V` or `R`) with no local file | Not found locally. Applied `V` versions above every local one are ignored ("future" migrations of a newer release). |
| A row with `success = false` | Failed migration |
| Two `V` scripts with the same version (`1.0` equals `1`) | Duplicate |
| No history table | Never migrated |
| `${…}` in a project script | Refused: only callbacks may use placeholders, because Flyway's checksum of a repeatable script includes the replaced values |

Callbacks (`framework/packages/core/sql/callbacks`) are not migrations and are not checked. It also refuses to start if a table exists in `public`.

## Still open

- Where the production database lives is the project's choice: a hosted PostgreSQL in the guides ([deployment.md](deployment.md#guides)).
