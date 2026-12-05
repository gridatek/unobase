# Unobase — Architecture

> Status: built, except the parts in [Later](#later). Two backends (Java and Node) implement the same spec and pass the same tests.

See also: [backend.md](backend.md) · [database-structure.md](database-structure.md) · [authentication.md](authentication.md) · [storage.md](storage.md) · [email.md](email.md) · [development-and-testing.md](development-and-testing.md) · [configuration.md](configuration.md)

## Vision

> **Name:** Unobase ("uno": one base), domain **unobase.dev** (bought 2026-12-04). npm packages use the `@unobase` scope (`@unobase/client`, `@unobase/server`); the Java package is `dev.unobase`, matching the domain. The working name was **Monobase**, renamed because its domains were taken: the client versions 0.1.0 to 0.1.2 were published as `@monobase-dev/client`, and the GitHub repository was `klagrida/monobase` (now `klagrida/unobase`; GitHub redirects the old URLs).

Unobase is **not a hosted platform like Supabase**. It is a framework that helps developers **build apps faster** and **share code between projects**. Each project is a normal, self-contained app that uses the framework's shared libraries.

## Goals

1. **Easy, cheap deployment** — a single app and a database, not a stack of containers.
2. **No serverless functions** — business logic starts in PostgreSQL functions, to keep costs low while a project has few users, and can move to the backend's own code at any time (see [Where the logic lives](#where-the-logic-lives-sql-to-start-code-always-possible)), in a normal, always-running app.

## Access rule

Clients **never** connect to the database directly. Every request goes through the project's **`backend`** app — a normal, always-running application (no serverless functions):

```text
frontend  →  backend  →  PostgreSQL
```

Only `backend` holds database credentials.

## Where the logic lives: SQL to start, code always possible

**The backend is mandatory; SQL is a starting point.** Business logic starts as PostgreSQL functions mainly **for cost**: the backend stays a thin, generic layer, so a project without users yet costs little more than its PostgreSQL database plus the smallest backend instance (the [Node backend](backend-node.md) exists for this). It is also fast to write: one function is an endpoint, typed, protected by RLS. But it's a choice for the start, not a lock-in: when the project grows, and can afford it, the logic can move to code. A project may move logic to its backend's language (Java, Node, …) **one piece at a time**, and in the long run use less and less from the database beyond storing data.

The rule: **any piece of SQL logic can move to backend code without the frontend noticing.**

| Piece | In SQL | Moved to code |
|---|---|---|
| An endpoint | `public.<name>()` at `/rpc/<name>` | A route in the backend on the same `/rpc/<name>` path (see below), or a custom endpoint |
| A background job | `jobs_handlers.<kind>()` | A code handler of the same kind: it wins over the SQL one ([jobs.md](jobs.md)) |
| A realtime event | `realtime.publish()` in a function or trigger | The backend calls `realtime.publish()` itself, in the **same transaction** as its change ([realtime.md](realtime.md)) |
| A job | `jobs.enqueue()` in a function or trigger | The backend calls `jobs.enqueue()` in the same transaction as its change |

What stays in the database whichever language the logic is in:

- **The data, and its protection:** the backend runs SQL as the user (`db.asUser()`), so RLS keeps every user to their own rows, in code as in SQL.
- **Transactional side effects:** events and jobs are rows written with the change. The backend publishes and enqueues through these SQL functions, in its own transaction, rather than through a separate API that could send an event for a change that rolled back.

### Moving an RPC function to code

A backend route on `POST /rpc/<name>` **replaces** the SQL function of that name: same path, so the frontend doesn't change.

1. Write the route: a Spring `@PostMapping("/rpc/<name>")` (Spring prefers it to the framework's `/rpc/{name}`), or `app.post('/rpc/<name>', …)` in the Node backend's `configure` (the framework's route then lets it answer).
2. Describe it in the project's `api/openapi.yaml` like the generated function: only `post`, `operationId: <name>`, `tags: [functions]`, and the same request and response. It replaces the generated path in `/openapi.json`, and `nx run demo:api-types` keeps typing it with the functions (`client.rpc('<name>', …)`): nothing changes for the client. The backend refuses to start if one of these rules is broken.
3. Drop the SQL function once the code is live (a `DROP FUNCTION` migration), or keep it and call it from the route.

- **Open like every `/rpc` function:** the framework doesn't require a login; the route decides (`requireUser` / `CurrentUser`), and runs its SQL as the caller (`db.asUser`) so RLS still applies.
- **Dev mode:** a warning when such a route and the spec differ, as for custom endpoints.
- **In the demo:** `hello` is answered by code in both backends (`HelloFunction.java`, `backend-node/src/main.ts`), with the same answers as the SQL function, kept to show the route wins. Each adds an `X-Demo-Implementation` header, so the E2E tests can tell the code answered.

## Workspace structure

The repository is an **Nx workspace** (monorepo) with two parts: the **framework** itself, and **projects** built with it.

```text
unobase/                           (Nx workspace)
├── nx.json
├── package.json
├── framework/                      ← the framework itself
│   ├── spec/                       (the contract: HTTP API + Postgres conventions — see Multi-language backends)
│   ├── backend-java/               (Java backend library: unobase-spring-boot-starter — auto /rpc, auth, storage, realtime, jobs, user → PostgreSQL)
│   ├── backend-node/               (Node backend library: @unobase/server — the same, see backend-node.md)
│   ├── client/                     (TypeScript client: @unobase/client — see client.md)
│   └── admin-ui/                   (Angular admin library, included by each project — later)
└── projects/                       ← projects built with the framework
    └── demo/                       (example project — see below)
```

- **Built:** `framework/spec` (the OpenAPI document of the fixed endpoints, see [openapi.md](openapi.md)), `framework/backend-java`, `framework/backend-node`, `framework/client` (see [client.md](client.md)) and `projects/demo`. `framework/admin-ui` is planned, not created yet.
- **Projects depend on the framework only through its libraries** (e.g. `backend` depends on `unobase-spring-boot-starter`, built from `framework/backend-java`), exactly as an outside user's project would.
- Later, a **`unobase` CLI** creates new projects with the standard layout, and Nx becomes optional (see [Later](#later)).
- **Nx + Maven:** the Maven modules are Nx projects whose targets call the Maven wrapper (`node tools/mvnw.mjs`); Maven itself still builds them.

## Multi-language backends

A project picks its `backend` language: **Java** or **Node** (TypeScript), both built. The framework is designed so that more can be added (maybe Python or Go).

### Only `backend` depends on the language

| Part | Language | Tied to Java? |
|---|---|---|
| `db/` (migrations, functions, policies, seeds) | SQL | No |
| Schema rule (only `public` exposed) | PostgreSQL | No |
| Passing the user (`SET LOCAL ROLE`, `app.user_id`, `auth.user_id()`) | PostgreSQL | No |
| Auth and storage tables | SQL | No |
| HTTP API (`POST /rpc/<name>`, login, upload…) | HTTP | No |
| `frontend` + TypeScript client | TypeScript | No |
| Docker, ports, `.env` | Configuration | No |
| **`backend` runtime** | **Java or Node** | **Yes — the only part** |

Adding a language = writing **another `backend` runtime** that follows the same rules. The SQL, the database and the frontend stay exactly the same.

### Rules that keep this possible

1. **A written specification** (`framework/spec/`) defines the HTTP endpoints and their JSON (in OpenAPI, see [openapi.md](openapi.md)), the Postgres conventions (roles, settings, schemas) and the folder layout. Both backends implement it.
2. **A shared test suite:** API and E2E tests are black-box HTTP calls against a running `backend` (see [development-and-testing.md](development-and-testing.md)), so they work for any language. A new backend is complete when it passes the same tests.
3. **Migrations outside the app:** every backend uses Flyway, run **before** the app starts: a `migrate` service in Docker Compose locally and in CI, and a GitHub Actions step before the deploy in production. The bootstrap (roles, grants, the `public` check) lives in shared Flyway SQL callbacks. The app only checks that nothing is pending. See [migrations.md](migrations.md).
4. **No Java-only behavior:** anything the Java backend does must be described in the spec, never only in code.

### Backends in the workspace

```text
framework/
├── spec/                    (the contract)
├── backend-java/            (Java, Spring Boot starter — built)
├── backend-node/            (TypeScript, Hono — @unobase/server, built)
├── backend-python/          (later, maybe)
└── client/
```

Each backend runtime is a folder `framework/backend-<language>`; its package keeps the ecosystem's naming convention (e.g. `unobase-spring-boot-starter` for Maven, `@unobase/...` for npm).

Both follow rules 1–4: CI runs the same E2E tests against each, and both on one database, one after the other (see [development-and-testing.md](development-and-testing.md#where-tests-run)).

### `demo` — the example project (dogfooding)

`projects/demo` is built **with the framework**, like any user project, to prove the framework works and surface its pain points early.

- It gets **no shortcuts or special access**: it uses the framework the same way an outside project would.
- It also uses the shared admin (once built), like every project.

### Admin: shared code, one admin per project

There is **no central admin** for all projects. The admin is **shared code** provided by the framework:

- **Backend:** admin endpoints in `backend-java` (the Spring Boot starter), under their own prefix (`/_admin/`).
- **Frontend:** the `admin-ui` Angular library.

Each project includes them and gets **its own admin**, managing only that project (its users, files…).

## Project structure

Each project in `projects/` has the same layout:

```text
projects/
└── <project>/
    ├── compose.yaml   (Docker Compose for this project)
    ├── .env.example   (environment variables, committed — .env is gitignored)
    ├── frontend/      (client app — Angular by default; any framework can be used)
    │   └── Dockerfile
    ├── backend/       (the app every request goes through — Spring Boot 4 with the starter, or Node with @unobase/server)
    │   └── Dockerfile
    ├── api/           (the project's own OpenAPI spec: its custom endpoints, see openapi.md)
    └── db/            (SQL: migrations, functions, policies, seeds)
```

- `frontend` — talks only to `backend`, over HTTP. The framework does not depend on a specific frontend technology: Angular is the default, but React, Vue, a mobile app or anything else that can make HTTP calls works the same way.
- `backend` — see [backend.md](backend.md).
- `api` — see [openapi.md](openapi.md#custom-endpoints-the-projects-own-spec).
- `db` — see [database-structure.md](database-structure.md).

The demo has both backends (`backend/` in Java, `backend-node/` in Node) to test them side by side; a project needs only one.
- `compose.yaml` and `Dockerfile`s — see [Docker](development-and-testing.md#docker).
- `.env` / `.env.example` and ports — see [configuration.md](configuration.md).

## Later

Next, in this order: **email verification and password reset** (built on [email](email.md)), then **roles** (e.g. `admin`, see [authentication.md](authentication.md#later)).

- **Admin** (see [Admin: shared code, one admin per project](#admin-shared-code-one-admin-per-project)). Must be protected separately from the normal API (own login, or IP / Cloudflare Access restriction) and live under its own prefix (e.g. `/_admin/`). Until then, use a database tool (DBeaver, pgAdmin, psql) — locally on the project's DB port, on a server through an SSH tunnel.
- **A `unobase` CLI, with Nx optional** (decided 2026-12-05; after the base features): the commands move into an npm CLI (`npx unobase …`), and Nx targets just call it, so a project doesn't have to use Nx. Both layouts: several projects in a monorepo (like this repository), or one project per repository (`npx unobase create my-app`).
  - **Create files:** a project (folders, starter migrations, `compose.yaml`, `.env` with the next free port block), a migration (`V<n>__<name>.sql`), a function or policy (`R__<group>_<order>_<name>.sql` with the next order number).
  - **Run tasks:** `up`, `migrate`, `db-reset`, `api-types`, `dev`. Today they are plain Nx targets of the demo (`nx run demo:up`, `nx run demo:api-types`, …).
  - With it, publish `@unobase/server` to npm and the Spring starter to Maven Central.
- **Prefix the framework's schemas** (`ub_auth`, `ub_jobs`, …) so every plain schema name is free for projects: leaning towards it, to decide before the first release after looking at other frameworks ([database-structure.md](database-structure.md#names-reserved-by-the-framework-to-decide-prefix-our-schemas)).
- **Deployment** — the frontend is decided ([deployment.md](deployment.md): one build, `config.json`, any static host, the API on the same origin or its own); the backend and the database are to be discussed.
