# Unobase — Architecture

> Status: built, except the parts in [Later](#later). The backend runs on Node; a Java backend existed until 2026-12-06 and was removed ([backend.md](backend.md)). Since 2026-12-07 [the backend is split into packages](#the-backend-split-into-packages-and-a-generator-per-framework), and generated per framework.

See also: [backend.md](backend.md) · [database-structure.md](database-structure.md) · [authentication.md](authentication.md) · [storage.md](storage.md) · [email.md](email.md) · [development-and-testing.md](development-and-testing.md) · [configuration.md](configuration.md)

## Vision

> **Name:** Unobase ("uno": one base), domain **unobase.dev** (bought 2026-12-04). npm packages use the `@unobase` scope (`@unobase/client`, `@unobase/core`). The working name was **Monobase**, renamed because its domains were taken: the client versions 0.1.0 to 0.1.2 were published as `@monobase-dev/client`, and the GitHub repository was `klagrida/monobase` (now `klagrida/unobase`; GitHub redirects the old URLs).

Unobase is **not a hosted platform like Supabase**. It is a framework that helps developers **build apps faster** and **share code between projects**. Each project is a normal, self-contained app that uses the framework's shared libraries.

## Goals

1. **Easy, cheap deployment** — a single app and a database, not a stack of containers. Unobase ships guides, not deploy tooling ([deployment.md](deployment.md#guides)).
2. **No serverless functions** — business logic starts in PostgreSQL functions, to keep costs low while a project has few users, and can move to the backend's own code at any time (see [Where the logic lives](#where-the-logic-lives-sql-to-start-code-always-possible)), in a normal, always-running app.

## What the framework provides

Three kinds of things, with different owners:

| Kind | What | Who changes it |
|---|---|---|
| **Libraries** | The client (`@unobase/client`), the backend packages ([below](#the-backend-split-into-packages-and-a-generator-per-framework)), the framework's SQL, the `unobase` CLI | We do, through new versions |
| **Working apps** | The admin (`admin-frontend`, `admin-backend`, [admin.md](admin.md)): run as they are, never generated into a project | We do, through new versions. A builder who doesn't like ours builds their own on the libraries |
| **Generated code** | What the CLI creates once: the project's backend and `unobase/` (`db/`, `.env`) | The builder, from then on: we never update it |

The frontend is the builder's, in any technology: the framework doesn't generate it ([cli.md](cli.md)).

## The backend: split into packages, and a generator per framework

> Built (decided 2026-12-07). The rest of this document describes the backend with every piece, as the example projects use it.

**Why split.** The client is one package with everything, and that's fine: a frontend's build drops the code it doesn't use. A backend has no such step: a package brings all its code and all its dependencies (Better Auth, an S3 client, a mail library…), used or not. So the backend takes **only the pieces it needs**:

| Package | What | The libraries it uses (peer dependencies: [their versions are the builder's](backend.md#versions)) |
|---|---|---|
| `@unobase/core` | Settings, the database (`db.asUser`), errors, the user of a request, CORS, the startup check of migrations, the framework's SQL, `createBackend()` with the pieces, and the small HTTP layer their routes are written on | `postgres` |
| `@unobase/auth` | Accounts and sessions, external mode, the login server ([authentication.md](authentication.md)) | `better-auth` and its plugins, `jose` |
| `@unobase/rpc` | `/rpc`: the exposed SQL functions | |
| `@unobase/storage` | `/storage`: local disk or S3 ([storage.md](storage.md)) | `aws4fetch` |
| `@unobase/realtime` | Events (SSE) and live channels (WebSocket) ([realtime.md](realtime.md)) | `ws` |
| `@unobase/jobs` | The job worker and schedules ([jobs.md](jobs.md)) | |
| `@unobase/email` | Sending the `send_email` jobs ([email.md](email.md)) | `nodemailer` |
| `@unobase/openapi` | `/openapi.json`, `/docs`, `unobase api-types` ([openapi.md](openapi.md)) | `yaml` |
| `@unobase/admin` | The admin API, and the admin frontend at `/admin/` ([admin.md](admin.md)) | |
| `@unobase/hono`, `@unobase/express`, `@unobase/fastify` | The adapters: the backend in the project's framework ([backend.md](backend.md#frameworks)) | the framework (a peer dependency) |

- **Flat folders** in `framework/packages/`: `core`, `auth`, … next to `client` and `cli`. The working apps are in `framework/apps/`.
- **A piece** is a function returning an object with hooks (`framework/packages/core/src/backend.ts`, `Piece`): its open paths, its setup, middleware, routes, start and stop. `createBackend({ pieces: [auth(), rpc()] })` of `core` runs them in order. What a piece creates (`backend.jobs`, `backend.store`, `backend.functions`…) is on the `backend` given to the others and to the project's code; each package adds its fields to core's `Backend` type. Some need another before them: `email` needs `jobs`, `openapi` needs `rpc`.
- **"Who is this request's user"** is a small interface in `core` (`Sessions`), which `realtime` reads; `auth` provides it, and reports the sessions that end. **A backend without `auth`** has no login: every request is anonymous, the access rule ("login required") is off, and the SQL functions and the project's routes decide.
- **The framework's SQL stays in one piece**, in `core`: its tables reference each other (files and jobs belong to users). A backend without some pieces still has all of it: unused tables cost nothing.

**A generator per framework.** The builder chooses the backend's framework; the CLI generates it, with the chosen pieces:

```bash
unobase new backend --framework hono --with auth,rpc,storage,realtime,jobs,email,openapi,admin --dir backend
```

- It writes a `main.ts` that assembles only those pieces, and a `package.json` with only those packages. Default: every piece, in `backend/` ([cli.md](cli.md#generating-the-backend)).
- **Hono, Express, Fastify or NestJS** (decided 2026-12-07; NestJS uses the Express adapter). The pieces don't depend on any of them: their routes are written on the web's standard `Request` and `Response`, with a small router of core's. An adapter per framework runs them in the project's app: a middleware (a plugin in Fastify) answers the framework's routes and puts the request's user on the framework's own request for the project's routes ([backend.md](backend.md#frameworks)). Another framework is another adapter, about 100 lines, and a template.
- `unobase create` uses it for the project's backend (it takes the same options).
- Generated code is the builder's afterwards: a new version of the packages brings the fixes, not the template's.

**Publishing:** every package is released with the others, one version ([cli.md](cli.md#publishing)). Each new npm name needs a first publish with a temporary token, then trusted publishing.

## Access rule

Clients **never** connect to the database directly. Every request goes through the project's **`backend`** app — a normal, always-running application (no serverless functions):

```text
frontend  →  backend  →  PostgreSQL
```

Only `backend` holds database credentials.

## Where the logic lives: SQL to start, code always possible

**The backend is mandatory; SQL is a starting point.** Business logic starts as PostgreSQL functions mainly **for cost**: the backend stays a thin, generic layer, so a project without users yet costs little more than its PostgreSQL database plus the smallest backend instance (a small Node server, [backend.md](backend.md)). It is also fast to write: one function is an endpoint, typed, protected by RLS. But it's a choice for the start, not a lock-in: when the project grows, and can afford it, the logic can move to code. A project may move logic to TypeScript in its backend **one piece at a time**, and in the long run use less and less from the database beyond storing data.

The rule: **any piece of SQL logic can move to backend code without the frontend noticing.**

| Piece | In SQL | Moved to code |
|---|---|---|
| An endpoint | `public.<name>()` at `/rpc/<name>` | A route in the backend on the same `/rpc/<name>` path (see below), or a custom endpoint |
| A background job | `private.job_<kind>()` | A code handler of the same kind: it wins over the SQL one ([jobs.md](jobs.md)) |
| A realtime event | `ub_realtime.publish()` in a function or trigger | The backend calls `ub_realtime.publish()` itself, in the **same transaction** as its change ([realtime.md](realtime.md)) |
| A job | `ub_jobs.enqueue()` in a function or trigger | The backend calls `ub_jobs.enqueue()` in the same transaction as its change |

What stays in the database whichever language the logic is in:

- **The data, and its protection:** the backend runs SQL as the user (`db.asUser()`), so RLS keeps every user to their own rows, in code as in SQL.
- **Transactional side effects:** events and jobs are rows written with the change. The backend publishes and enqueues through these SQL functions, in its own transaction, rather than through a separate API that could send an event for a change that rolled back.

### Moving an RPC function to code

A backend route on `POST /rpc/<name>` **replaces** the SQL function of that name: same path, so the frontend doesn't change.

1. Write the route: `app.post('/rpc/<name>', …)` in the backend's app (the framework's route then lets it answer).
2. Describe it in the backend's `openapi.yaml` like the generated function: only `post`, `operationId: <name>`, `tags: [functions]`, and the same request and response. It replaces the generated path in `/openapi.json`, and `unobase api-types` keeps typing it with the functions (`client.rpc('<name>', …)`): nothing changes for the client. The backend refuses to start if one of these rules is broken.
3. Drop the SQL function once the code is live (a `DROP FUNCTION` migration), or keep it and call it from the route.

- **Open like every `/rpc` function:** the framework doesn't require a login; the route decides (`requireUser`), and runs its SQL as the caller (`db.asUser`) so RLS still applies.
- **Dev mode:** a warning when such a route and the spec differ, as for custom endpoints.
- **In the demo:** `hello` is answered by code (`backend/src/main.ts`), with the same answers as the SQL function, kept to show the route wins. It adds an `X-Demo-Implementation` header, so the E2E tests can tell the code answered.

## Workspace structure

The repository is an **Nx workspace** (monorepo) with two parts: the **framework** itself, and **projects** built with it.

```text
unobase/                           (Nx workspace)
├── nx.json
├── package.json
├── framework/                      ← the framework itself
│   ├── packages/                   (the libraries, each an npm package: we update them through new versions)
│   │   ├── core/                   (backend library: @unobase/core — settings, database, the request's user, createBackend() with the pieces, see backend.md)
│   │   ├── auth/ rpc/ storage/ realtime/ jobs/ email/ openapi/ admin/
│   │   │                           (the backend's pieces: @unobase/auth, … — see above)
│   │   ├── hono/ express/ fastify/
│   │   │                           (the adapters: the backend in the project's framework — see backend.md)
│   │   ├── client/                 (TypeScript client: @unobase/client — see client.md)
│   │   └── cli/                    (the unobase command: @unobase/cli — see cli.md)
│   ├── apps/                       (the working apps the framework provides, optional for each project)
│   │   ├── admin-frontend/         (the admin app — see admin.md)
│   │   └── admin-backend/          (its own backend: the admin piece on a project's database, in Hono)
│   ├── sql/                        (the framework's SQL, applied before each project's — see migrations.md)
│   └── spec/                       (the contract: HTTP API + Postgres conventions — see The specification)
└── projects/                       ← projects built with the framework
    └── demo/                       (example project — see below)
```

- **Built:** `framework/packages/openapi/spec` (the OpenAPI document of the fixed endpoints, see [openapi.md](openapi.md)), the backend packages (`framework/packages/core`, and its pieces), `framework/packages/cli`, `framework/packages/core/sql`, `framework/packages/client` (see [client.md](client.md)), `framework/apps/admin-frontend` (see [admin.md](admin.md)) and `projects/demo`. `framework/apps/admin-backend` is planned: the folder is there, empty.
- **Projects depend on the framework only through its libraries** (e.g. `backend` depends on `@unobase/core` and the pieces, built from `framework/packages/`), exactly as an outside user's project would.
- The **`unobase` CLI** creates new projects with the standard layout; Nx is optional ([cli.md](cli.md)).

## The specification

The backend's behavior is written down, not only coded, so the backend could be rewritten (another language, another library) without the database or the frontend changing:

1. **A written specification** (`framework/packages/openapi/spec/`) defines the HTTP endpoints and their JSON (in OpenAPI, see [openapi.md](openapi.md)), the Postgres conventions (roles, settings, schemas) and the folder layout.
2. **A black-box test suite:** API and E2E tests are HTTP calls against a running `backend` (see [development-and-testing.md](development-and-testing.md)), so they don't depend on its code.
3. **Migrations outside the app:** Flyway runs **before** the app starts: `migrate` services in Docker Compose locally and in CI, and a GitHub Actions step before the deploy in production. The bootstrap (roles, grants, the `public` check) lives in Flyway SQL callbacks. The app only checks that nothing is pending. See [migrations.md](migrations.md).

Only `backend` is code: `unobase/db/`, the schema rules, passing the user to PostgreSQL (`SET LOCAL ROLE`, `app.user_id`, `ub_auth.user_id()`), the HTTP API, the frontend and the client, Docker, ports and `.env` are SQL, HTTP or configuration. (A Java backend implemented the same spec and passed the same tests until 2026-12-06.)

### `demo` — the example project (dogfooding)

`projects/demo` is built **with the framework**, like any user project, to prove the framework works and surface its pain points early.

- It gets **no shortcuts or special access**: it uses the framework the same way an outside project would.
- It also uses the shared admin (once built), like every project.

### Admin: working apps, one admin per project

There is **no central admin** for all projects. The admin is made of **working apps** the framework provides (`admin-frontend`, `admin-backend`): a project may run them, on its own database, and gets **its own admin**, managing only that project. They are not generated into the project. See [admin.md](admin.md).

## Project structure

Each project in `projects/` has the same layout:

```text
projects/
└── <project>/
    ├── unobase/       (Unobase's folder, like Supabase's supabase/)
    │   ├── db/            (SQL: migrations, functions, policies, seeds)
    │   ├── compose.yaml   (optional: its own services, on top of the framework's)
    │   ├── .env.example   (environment variables, committed — .env is gitignored)
    │   └── unobase.json   (optional: what the unobase command can't guess)
    ├── frontend/      (client app — Angular by default; any framework can be used)
    │   └── Dockerfile
    ├── backend/       (the app every request goes through — Node with @unobase/core and the pieces)
    │   ├── openapi.yaml   (its own OpenAPI spec: its custom endpoints, see openapi.md)
    │   └── Dockerfile
```

- `frontend` — talks only to `backend`, over HTTP. The framework does not depend on a specific frontend technology: Angular is the default, but React, Vue, a mobile app or anything else that can make HTTP calls works the same way.
- `backend` — see [backend.md](backend.md); its `openapi.yaml`, [openapi.md](openapi.md#custom-endpoints-the-projects-own-spec).
- `db` — see [database-structure.md](database-structure.md).

- The services (the framework's `compose.yaml`, and the project's own on top) and the `Dockerfile`s — see [Docker](development-and-testing.md#docker).
- `unobase/.env` / `unobase/.env.example` and ports — see [configuration.md](configuration.md).

## Later

- **Admin accounts apart from the app's users** ([admin.md](admin.md#next-steps)), if the `admin` role proves too little.
- **Backends in other frameworks** (Koa…): [the generator](#the-backend-split-into-packages-and-a-generator-per-framework) has Hono, Express, Fastify and NestJS.
