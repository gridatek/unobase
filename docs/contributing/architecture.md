# Unobase — Architecture

> Status: built, except the parts in [Later](#later). The backend runs on Node; a Java backend existed until 2026-12-06 and was removed ([backend.md](../get-started/backend.md)). Since 2026-12-07 [the backend is split into packages](#the-backend-split-into-packages-with-an-adapter-per-framework); since 2026-12-08 the builder writes it, in their stack.

See also: [backend.md](../get-started/backend.md) · [database-structure.md](../database/database-structure.md) · [authentication.md](../auth/authentication.md) · [storage.md](../features/storage.md) · [email.md](../features/email.md) · [development-and-testing.md](development-and-testing.md) · [configuration.md](../get-started/configuration.md)

## Vision

> **Name:** Unobase ("uno": one base), domain **unobase.dev** (bought 2026-12-04). npm packages use the `@unobase` scope (`@unobase/client`, `@unobase/core`). The working name was **Monobase**, renamed because its domains were taken: the client versions 0.1.0 to 0.1.2 were published as `@monobase-dev/client`, and the GitHub repository was `klagrida/monobase`, then `klagrida/unobase` (now `gridatek/unobase`; GitHub redirects the old URLs).

Unobase is **not a hosted platform like Supabase**. It is a framework that helps developers **build apps faster** and **share code between projects**. Each project is a normal, self-contained app that uses the framework's shared libraries.

## Goals

1. **Easy, cheap deployment** — a single app and a database, not a stack of containers. Unobase ships guides, not deploy tooling ([deployment.md](../deploy/README.md#guides)).
2. **No serverless functions** — business logic starts in PostgreSQL functions, to keep costs low while a project has few users, and can move to the backend's own code at any time (see [Where the logic lives](#where-the-logic-lives-sql-to-start-code-always-possible)), in a normal, always-running app.

## What the framework provides

Three kinds of things, with different owners:

| Kind | What | Who changes it |
|---|---|---|
| **Libraries** | The client (`@unobase/client`), the backend packages ([below](#the-backend-split-into-packages-with-an-adapter-per-framework)), the framework's SQL, the `unobase` CLI and its Nx plugin (`@unobase/nx`) | We do, through new versions |
| **Working apps** | The admin (`admin-frontend`, `admin-backend`, [admin.md](../features/admin.md)): run as they are, never generated into a project | We do, through new versions. A builder who doesn't like ours builds their own on the libraries |
| **The builder's code** | Their backend and frontend, in their stack (the backend on the libraries, [backend.md](../get-started/backend.md#your-backend)), and the project's `unobase/` (`unobase.yaml`, `db/`), which `unobase init` starts once | The builder: we never update it |

The framework generates no backend and no frontend (decided 2026-12-08): the builder's stack is theirs ([cli.md](../get-started/cli.md#starting-a-project)).

## The backend: split into packages, with an adapter per framework

> Built (decided 2026-12-07). The rest of this document describes the backend with every piece, as the example projects use it.

**Why split.** The client is one package with everything, and that's fine: a frontend's build drops the code it doesn't use. A backend has no such step: a package brings all its code and all its dependencies (Better Auth, an S3 client, a mail library…), used or not. So the backend takes **only the pieces it needs**:

| Package | What | The libraries it uses (peer dependencies: [their versions are the builder's](../get-started/backend.md#versions)) |
|---|---|---|
| `@unobase/core` | Settings, the database (`db.asUser`), errors, the user of a request, CORS, the startup check of migrations, the framework's SQL, `createBackend()` with the pieces, and the small HTTP layer their routes are written on | `postgres` |
| `@unobase/auth` | Accounts and sessions, external mode, the login server ([authentication.md](../auth/authentication.md)) | `better-auth` and its plugins, `jose` |
| `@unobase/rpc` | `/rpc`: the exposed SQL functions | |
| `@unobase/storage` | `/storage`: local disk or S3 ([storage.md](../features/storage.md)) | `aws4fetch` |
| `@unobase/realtime` | Events (SSE) and live channels (WebSocket) ([realtime.md](../features/realtime.md)) | `ws` |
| `@unobase/jobs` | The job worker and schedules ([jobs.md](../features/jobs.md)) | |
| `@unobase/email` | Sending the `send_email` jobs ([email.md](../features/email.md)) | `nodemailer` |
| `@unobase/openapi` | `/openapi.json`, `/docs`, `unobase api-types` ([openapi.md](../database/openapi.md)) | `yaml` |
| `@unobase/admin` | The admin API, and the admin frontend at `/admin/` ([admin.md](../features/admin.md)) | |
| `@unobase/hono`, `@unobase/express`, `@unobase/fastify` | The adapters: the backend in the project's framework ([backend.md](../get-started/backend.md#frameworks)) | the framework (a peer dependency) |

- **Flat folders** in `framework/packages/`: `core`, `auth`, … next to `client` and `cli`. The working apps are in `framework/apps/`.
- **A piece** is a function returning an object with hooks (`framework/packages/core/src/backend.ts`, `Piece`): its open paths, its setup, middleware, routes, start and stop. `createBackend({ pieces: [auth(), rpc()] })` of `core` runs them in order. What a piece creates (`backend.jobs`, `backend.store`, `backend.functions`…) is on the `backend` given to the others and to the project's code; each package adds its fields to core's `Backend` type. Some need another before them: `email` needs `jobs`, `openapi` needs `rpc`.
- **"Who is this request's user"** is a small interface in `core` (`Sessions`), which `realtime` reads; `auth` provides it, and reports the sessions that end. **A backend without `auth`** has no login: every request is anonymous, the access rule ("login required") is off, and the SQL functions and the project's routes decide.
- **The framework's SQL stays in one piece**, in `core`: its tables reference each other (files and jobs belong to users). A backend without some pieces still has all of it: unused tables cost nothing.

**An adapter per framework.** The builder's backend is an app of their framework, with the pieces they choose ([backend.md](../get-started/backend.md#your-backend)):

- **Hono, Express, Fastify or NestJS** (decided 2026-12-07; NestJS uses the Express adapter). The pieces don't depend on any of them: their routes are written on the web's standard `Request` and `Response`, with a small router of core's. An adapter per framework runs them in the project's app: a middleware (a plugin in Fastify) answers the framework's routes and puts the request's user on the framework's own request for the project's routes ([backend.md](../get-started/backend.md#frameworks)). Another framework is another adapter, about 100 lines.
- **No generator** (decided 2026-12-08, it existed from 2026-12-07): `unobase new backend` wrote a `main.ts` and a `package.json` per framework. The builder writes those few lines in their stack instead; a new version of the packages brings the fixes.

**Publishing:** every package is released with the others, one version ([cli.md](../get-started/cli.md#publishing)). Each new npm name needs a first publish with a temporary token, then trusted publishing.

## Access rule

Clients **never** connect to the database directly. Every request goes through the project's **`backend`** app — a normal, always-running application (no serverless functions):

```text
frontend  →  backend  →  PostgreSQL
```

Only `backend` holds database credentials.

## Where the logic lives: SQL to start, code always possible

**The backend is mandatory; SQL is a starting point.** Business logic starts as PostgreSQL functions mainly **for cost**: the backend stays a thin, generic layer, so a project without users yet costs little more than its PostgreSQL database plus the smallest backend instance (a small Node server, [backend.md](../get-started/backend.md)). It is also fast to write: one function is an endpoint, typed, protected by RLS. But it's a choice for the start, not a lock-in: when the project grows, and can afford it, the logic can move to code. A project may move logic to TypeScript in its backend **one piece at a time**, and in the long run use less and less from the database beyond storing data.

The rule: **any piece of SQL logic can move to backend code without the frontend noticing.**

| Piece | In SQL | Moved to code |
|---|---|---|
| An endpoint | `public.<name>()` at `/rpc/<name>` | A route in the backend on the same `/rpc/<name>` path (see below), or a custom endpoint |
| A background job | `protected.job_<kind>()` | A code handler of the same kind: it wins over the SQL one ([jobs.md](../features/jobs.md)) |
| A realtime event | `ub_realtime.publish()` in a function or trigger | The backend calls `ub_realtime.publish()` itself, in the **same transaction** as its change ([realtime.md](../features/realtime.md)) |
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

- **Built:** `framework/packages/openapi/spec` (the OpenAPI document of the fixed endpoints, see [openapi.md](../database/openapi.md)), the backend packages (`framework/packages/core`, and its pieces), `framework/packages/cli`, `framework/packages/core/sql`, `framework/packages/client` (see [client.md](../get-started/client.md)), `framework/apps/admin-frontend` (see [admin.md](../features/admin.md)) and `projects/demo`. `framework/apps/admin-backend` is planned: the folder is there, empty.
- **Projects depend on the framework only through its libraries** (e.g. `backend` depends on `@unobase/core` and the pieces, built from `framework/packages/`), exactly as an outside user's project would.
- The **`unobase` CLI** creates new projects with the standard layout; Nx is optional ([cli.md](../get-started/cli.md)).

## The specification

The backend's behavior is written down, not only coded, so the backend could be rewritten (another language, another library) without the database or the frontend changing:

1. **A written specification** (`framework/packages/openapi/spec/`) defines the HTTP endpoints and their JSON (in OpenAPI, see [openapi.md](../database/openapi.md)), the Postgres conventions (roles, settings, schemas) and the folder layout.
2. **A black-box test suite:** API and E2E tests are HTTP calls against a running `backend` (see [development-and-testing.md](development-and-testing.md)), so they don't depend on its code.
3. **Migrations outside the app:** Flyway runs **before** the app starts: `migrate` services in Docker Compose locally and in CI, and a GitHub Actions step before the deploy in production. The bootstrap (roles, grants, the `public` check) lives in Flyway SQL callbacks. The app only checks that nothing is pending. See [migrations.md](../database/migrations.md).

Only `backend` is code: `unobase/db/`, the schema rules, passing the user to PostgreSQL (`SET LOCAL ROLE`, `app.user_id`, `ub_auth.user_id()`), the HTTP API, the frontend and the client, Docker, ports and `.env` are SQL, HTTP or configuration. (A Java backend implemented the same spec and passed the same tests until 2026-12-06.)

### `demo` — the example project (dogfooding)

`projects/demo` is built **with the framework**, like any user project, to prove the framework works and surface its pain points early.

- It gets **no shortcuts or special access**: it uses the framework the same way an outside project would.
- It also uses the shared admin (once built), like every project.

### Admin: working apps, one admin per project

There is **no central admin** for all projects. The admin is made of **working apps** the framework provides (`admin-frontend`, `admin-backend`): a project may run them, on its own database, and gets **its own admin**, managing only that project. They are not generated into the project. See [admin.md](../features/admin.md).

## Project structure

Each project in `projects/` has the same layout:

```text
projects/
└── <project>/
    ├── unobase/       (Unobase's folder, like Supabase's supabase/)
    │   ├── unobase.yaml        (the project, the app's settings)
    │   ├── unobase-local.yaml  (what differs on this machine)
    │   ├── db/            (SQL: migrations, functions, policies, seeds)
    │   └── compose.yaml   (optional: its own services, on top of the framework's)
    ├── frontend/      (client app — Angular by default; any framework can be used)
    ├── backend/       (the app every request goes through — Node with @unobase/core and the pieces)
    │   ├── openapi.yaml   (its own OpenAPI spec: its custom endpoints, see openapi.md)
```

- `frontend` — talks only to `backend`, over HTTP. The framework does not depend on a specific frontend technology: Angular is the default, but React, Vue, a mobile app or anything else that can make HTTP calls works the same way.
- `backend` — see [backend.md](../get-started/backend.md); its `openapi.yaml`, [openapi.md](../database/openapi.md#custom-endpoints-the-projects-own-spec).
- `db` — see [database-structure.md](../database/database-structure.md).

- The services (the framework's `compose.yaml`, and the project's own on top) — see [Docker](development-and-testing.md#docker).
- `unobase/unobase.yaml`, `unobase-local.yaml`, and ports — see [configuration.md](../get-started/configuration.md).

## Later

- **Admin accounts apart from the app's users** ([admin.md](../features/admin.md#next-steps)), if the `admin` role proves too little.
- **Backends in other frameworks** (Koa…): [the adapters](#the-backend-split-into-packages-with-an-adapter-per-framework) are Hono, Express and Fastify (NestJS on Express).
