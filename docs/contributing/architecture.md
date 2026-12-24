# Unobase — Architecture

> Status: built, except the parts in [Later](#later). The backend runs on Node, [split into packages](#the-backend-split-into-packages-with-an-adapter-per-framework); the builder writes it, in their stack.

See also: [backend.md](../get-started/backend.md) · [database-structure.md](../database/database-structure.md) · [authentication.md](../auth/authentication.md) · [storage.md](../features/storage.md) · [email.md](../features/email.md) · [development-and-testing.md](development-and-testing.md) · [configuration.md](../get-started/configuration.md)

## Vision

> **Name:** Unobase ("uno": one base), domain **unobase.dev**, repository `gridatek/unobase`. npm packages use the `@unobase` scope (`@unobase/client`, `@unobase/core`…).

Unobase is the PostgreSQL-first backend framework for Node.js. PostgreSQL functions define a typed API. Each application runs the Unobase packages it needs alongside its own routes. Projects can share SQL and TypeScript libraries while keeping their own databases and deployment schedules.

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

The framework generates no backend and no frontend: the builder's stack is theirs ([cli.md](../get-started/cli.md#starting-a-project)).

## The backend: split into packages, with an adapter per framework

The rest of this document describes the backend with every feature, as the example projects use it.

**Why split.** The client is one package with everything, and that's fine: a frontend's build drops the code it doesn't use. A backend has no such step: a package brings all its code and all its dependencies (Better Auth, an S3 client, a mail library…), used or not. So the backend takes **only the features it needs**:

| Package | What | The libraries it uses (peer dependencies: [their versions are the builder's](../get-started/backend.md#versions)) |
|---|---|---|
| `@unobase/core` | `createUnobase()` with the features, `ApiError` and the types a backend uses; the framework's SQL. Its `internal` entry point, for the framework's packages only: settings, the database, the user of a request, CORS, and the small HTTP layer the features' routes are written on | `postgres` |
| `@unobase/auth` | Accounts and sessions, external mode, the login server ([authentication.md](../auth/authentication.md)) | `better-auth` and its plugins, `jose` |
| `@unobase/rpc` | `/api/rpc`: the exposed SQL functions | |
| `@unobase/storage` | `/api/storage`: local disk or S3 ([storage.md](../features/storage.md)) | `aws4fetch` |
| `@unobase/realtime` | Events (SSE) and live channels (WebSocket) ([realtime.md](../features/realtime.md)) | `ws` |
| `@unobase/jobs` | The job worker and schedules ([jobs.md](../features/jobs.md)) | |
| `@unobase/email` | Sending the `send_email` jobs ([email.md](../features/email.md)) | `nodemailer` |
| `@unobase/openapi` | `/api/openapi.json`, `/api/docs`, `unobase types`, the check of the project's routes' arguments ([openapi.md](../database/openapi.md), [types.md](../database/types.md)) | `yaml`, `ajv`, `ajv-formats` |
| `@unobase/admin` | The admin API, and the admin frontend at `/admin/` ([admin.md](../features/admin.md)) | |
| `@unobase/hono`, `@unobase/express`, `@unobase/fastify`, `@unobase/nestjs` | The adapters: the backend in the project's framework ([backend.md](../get-started/backend.md#frameworks)) | the framework (a peer dependency) |

- **Flat folders** in `framework/packages/`: `core`, `auth`, … next to `client` and `cli`. The working apps are in `framework/apps/`.
- **A feature** is a function returning an object with hooks (`framework/packages/core/src/backend.ts`, `Feature`): its open paths, its setup, middleware, routes, start and stop. `createUnobase({ features: [auth(), rpc()] })` of `core` runs them in order. What a feature creates (`backend.jobs`, `backend.storage`, `backend.functions`…) is on the `backend` given to the others and to the project's code; each package adds its fields to core's `FeatureContext` type. Some need another before them: `email` needs `jobs`, `openapi` needs `rpc`.
- **"Who is this request's user"** is a small interface in `core` (`Sessions`), which `realtime` reads; `auth` provides it, and reports the sessions that end. **A backend without `auth`** has no login: every request is anonymous, the access rule ("login required") is off, and the SQL functions and the project's routes decide.
- **The framework's SQL stays in one piece**, in `core`: its tables reference each other (files and jobs belong to users). A backend without some features still has all of it: unused tables cost nothing.

The application owns the server, and the adapter supplies the final routes and HTTP server to `start()`. A worker can run without HTTP. Features attach WebSockets in `listening`, start background work in `ready` and release resources in reverse order during `close()`. The [native startup guide](../get-started/backend.md#native-startup) shows each integration.

**An adapter per framework.** The builder's backend is an app of their framework, with the features they choose ([backend.md](../get-started/backend.md#your-backend)):

- **Hono, Express, Fastify or NestJS** (the NestJS module supports native Node HTTP, Express and Fastify). The features don't depend on any of them: their routes are written on the web's standard `Request` and `Response`, with a small router of core's. An adapter per framework runs them in the project's app: a middleware (a plugin in Fastify) answers the framework's routes and puts the request's user on the framework's own request for the project's routes ([backend.md](../get-started/backend.md#frameworks)). Another framework is another adapter, about 100 lines.
- **No generator:** the builder writes the few lines of their backend in their stack ([backend.md](../get-started/backend.md#your-backend)); a new version of the packages brings the fixes.

**Publishing:** every package is released with the others, one version ([cli.md](../get-started/cli.md#publishing)).

## Access rule

Clients **never** connect to the database directly. Every request goes through the project's **`backend`** app — a normal, always-running application (no serverless functions):

```text
frontend  →  backend  →  PostgreSQL
```

Only `backend` holds database credentials.

## Where the logic lives: SQL to start, code always possible

**The backend is mandatory; SQL is a starting point.** Business logic starts as PostgreSQL functions mainly **for cost**: the backend stays a thin, generic layer, so a project without users yet costs little more than its PostgreSQL database plus the smallest backend instance (a small Node server, [backend.md](../get-started/backend.md)). It is also fast to write: one function is an endpoint, typed, for logged-in users only unless it says otherwise. But it's a choice for the start, not a lock-in: when the project grows, and can afford it, the logic can move to code. A project may move logic to TypeScript in its backend **one piece at a time**, and in the long run use less and less from the database beyond storing data.

The rule: **any piece of SQL logic can move to backend code without the frontend noticing.**

| Piece | In SQL | Moved to code |
|---|---|---|
| An endpoint | `fn.<name>()` at `/api/rpc/<name>` | A route in the backend on the same `/api/rpc/<name>` path (see below), or a custom endpoint |
| A background job | `ub.job_<kind>()` | A code handler of the same kind: it wins over the SQL one ([jobs.md](../features/jobs.md)) |
| A realtime event | `ub.publish()` in a function or trigger | The backend calls `ub.publish()` itself, in the **same transaction** as its change ([realtime.md](../features/realtime.md)) |
| A job | `ub.enqueue_job()` in a function or trigger | The backend calls `ub.enqueue_job()` in the same transaction as its change |

What stays in the database whichever language the logic is in:

- **The data, and its second lock:** the backend runs SQL as the user (`db.transaction()`), so a query filters on `ub.user_id()` in code as in SQL, and the tables' policies apply to both.
- **Transactional side effects:** events and jobs are rows written with the change. The backend publishes and enqueues through these SQL functions, in its own transaction, rather than through a separate API that could send an event for a change that rolled back.

### Moving an RPC function to code

> Step by step, with an example: [sql-to-node.md](../get-started/sql-to-node.md).

A backend route on `POST /api/rpc/<name>` **replaces** the SQL function of that name: same path, so the frontend doesn't change.

1. Write the route: `app.post('/api/rpc/<name>', …)` in the backend's app (the framework's route then lets it answer).
2. Describe it in the backend's `openapi.yaml` like the generated function: only `post`, `operationId: <name>`, `tags: [functions]`, and the same request and response. It replaces the generated path in `/api/openapi.json`, and `unobase types` keeps typing it with the functions (`client.rpc('<name>', …)`): nothing changes for the client. The backend refuses to start if one of these rules is broken.
3. Drop the SQL function once the code is live (a `DROP FUNCTION` migration), or keep it and call it from the route.

- **It needs a login, like the function**, unless its path is in `publicRoutes` ([backend.md](../get-started/backend.md#your-routes-publicroutes)): the function's `@public` doesn't carry over. It runs its SQL as the caller (`db.transaction`).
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
│   │   ├── core/                   (backend library: @unobase/core — settings, database, the request's user, createUnobase() with the features, see backend.md)
│   │   ├── auth/ rpc/ storage/ realtime/ jobs/ email/ openapi/ admin/
│   │   │                           (the backend's features: @unobase/auth, … — see above)
│   │   ├── hono/ express/ fastify/ nestjs/
│   │   │                           (the adapters: the backend in the project's framework — see backend.md)
│   │   ├── client/                 (TypeScript client: @unobase/client — see client.md)
│   │   ├── cli/                    (the unobase command: @unobase/cli — see cli.md)
│   │   ├── nx/                     (the Nx plugin: @unobase/nx — see cli.md)
│   │   └── testing/                (the tests' helpers: @unobase/testing, never published)
│   └── apps/                       (the working apps the framework provides, optional for each project)
│       ├── admin-frontend/         (the admin page — see admin.md)
│       └── admin-backend/          (its own backend: the admin feature on a project's database, in Hono)
└── projects/                       ← projects built with the framework
    ├── demo/                       (the example of every feature — see below)
    ├── accounts/ shop/ helpdesk/ partner/
    │                               (a company's apps: one login server, its apps, an app of another company)
    ├── company-e2e/                (their E2E tests)
    └── react/                      (a React app with Better Auth UI's login, settings, organization and admin pages)
```

- **The framework's SQL** is in `framework/packages/core/sql` (applied before each project's, [migrations.md](../database/migrations.md)); **the contract** (the OpenAPI document of the fixed endpoints) in `framework/packages/openapi/spec` ([openapi.md](../database/openapi.md)).
- **Projects depend on the framework only through its libraries** (e.g. `backend` depends on `@unobase/core` and the features, built from `framework/packages/`), exactly as an outside user's project would.
- The **`unobase` CLI** starts a project's `unobase/` folder (`unobase init`) and runs its services; Nx is optional ([cli.md](../get-started/cli.md)).

## The specification

The backend's behavior is written down, not only coded, so the backend could be rewritten (another language, another library) without the database or the frontend changing:

1. **A written specification** (`framework/packages/openapi/spec/`) defines the HTTP endpoints and their JSON (in OpenAPI, see [openapi.md](../database/openapi.md)), the Postgres conventions (roles, settings, schemas) and the folder layout.
2. **A black-box test suite:** API and E2E tests are HTTP calls against a running `backend` (see [development-and-testing.md](development-and-testing.md)), so they don't depend on its code.
3. **Migrations outside the app:** Flyway runs **before** the app starts: `migrate` services in Docker Compose locally and in CI, and a GitHub Actions step before the deploy in production. The bootstrap (roles, grants, the `public` check) lives in Flyway SQL callbacks. See [migrations.md](../database/migrations.md).

Only `backend` is code: `unobase/db/`, the schema rules, passing the user to PostgreSQL (`SET LOCAL ROLE`, `app.user_id`, `ub.user_id()`), the HTTP API, the frontend and the client, Docker, ports and settings are SQL, HTTP or configuration.

### `demo` — the example project (dogfooding)

`projects/demo` is built **with the framework**, like any user project, to prove the framework works and surface its pain points early.

- It gets **no shortcuts or special access**: it uses the framework the same way an outside project would.
- It also uses the framework's admin, like every project.

### Admin: working apps, one admin per project

There is **no central admin** for all projects. The admin is made of **working apps** the framework provides (`admin-frontend`, `admin-backend`): a project may run them, on its own database, and gets **its own admin**, managing only that project. They are not generated into the project. See [admin.md](../features/admin.md).

## Project structure

Each project in `projects/` has the same layout:

```text
projects/
└── <project>/
    ├── unobase/       (Unobase configuration and SQL)
    │   ├── unobase.yaml        (the project, the app's settings)
    │   ├── unobase-local.yaml  (what differs on this machine)
    │   ├── db/            (SQL: migrations with their policies, functions, seeds)
    │   └── compose.yaml   (optional: its own services, on top of the framework's)
    ├── frontend/      (client app — Angular by default; any framework can be used)
    └── backend/       (the app every request goes through — Node with @unobase/core and the features)
        ├── config.yaml    (its settings, written by unobase backend-config: not committed)
        └── openapi.yaml   (its own OpenAPI spec: its custom endpoints, see openapi.md)
```

- `frontend` — talks only to `backend`, over HTTP. The framework does not depend on a specific frontend technology: Angular is the default, but React, Vue, a mobile app or anything else that can make HTTP calls works the same way.
- `backend` — see [backend.md](../get-started/backend.md); its `openapi.yaml`, [openapi.md](../database/openapi.md#custom-endpoints-the-projects-own-spec).
- `db` — see [database-structure.md](../database/database-structure.md).

- The services (the framework's `compose.yaml`, and the project's own on top) — see [Docker](development-and-testing.md#docker).
- `unobase/unobase.yaml`, `unobase-local.yaml`, and ports — see [configuration.md](../get-started/configuration.md).

## Later

- **Admin accounts apart from the app's users** ([admin.md](../features/admin.md#next-steps)), if the `admin` role proves too little.
- **Backends in other frameworks** (Koa…): [the adapters](#the-backend-split-into-packages-with-an-adapter-per-framework) are Hono, Express, Fastify and NestJS.
