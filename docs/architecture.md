# Monobase — Architecture

> Status: draft.

See also: [backend.md](backend.md) · [database-structure.md](database-structure.md) · [authentication.md](authentication.md) · [storage.md](storage.md) · [email.md](email.md) · [development-and-testing.md](development-and-testing.md) · [configuration.md](configuration.md)

## Vision

> **Name:** "Monobase" is a working name. As of 2026-12-03, the `monobase` npm package, GitHub name and main domains (`.com`, `.dev`, `.io`, `.app`, `.org`) are taken; the `@monobase` npm scope appears free. To revisit before any public release.

Monobase is **not a hosted platform like Supabase**. It is a framework that helps developers **build apps faster** and **share code between projects**. Each project is a normal, self-contained app that uses the framework's shared libraries.

## Goals

1. **Easy, cheap deployment** — a single app and a database, not a stack of containers.
2. **No serverless functions** — business logic lives in PostgreSQL functions, plus optional custom endpoints in a normal, always-running app.

## Access rule

Clients **never** connect to the database directly. Every request goes through the project's **`backend`** app — a normal, always-running application (no serverless functions):

```text
frontend  →  backend  →  PostgreSQL
```

Only `backend` holds database credentials.

## Workspace structure

The repository is an **Nx workspace** (monorepo) with two parts: the **framework** itself, and **projects** built with it.

```text
monobase/                           (Nx workspace)
├── nx.json
├── package.json
├── framework/                      ← the framework itself
│   ├── spring-boot-starter/        (Maven library: auto /rpc, auth, storage, user → PostgreSQL, admin endpoints)
│   ├── client/                     (TypeScript client for frontends)
│   └── admin-ui/                   (Angular admin library, included by each project — later)
└── projects/                       ← projects built with the framework
    └── demo/                       (example project — see below)
```

- **Projects depend on the framework only through its libraries** (e.g. `backend` depends on `spring-boot-starter`), exactly as an outside user's project would.
- Later, an **Nx generator** can create new projects in `projects/` with the standard layout (see [Later](#later-not-in-the-poc)).
- **Nx + Maven:** Nx's Maven support is less mature than its Gradle support (official Maven plugin or the community `@jnxplus/nx-maven`) — to verify when setting up the workspace.

### `demo` — the example project (dogfooding)

`projects/demo` is built **with the framework**, like any user project, to prove the framework works and surface its pain points early.

- It gets **no shortcuts or special access**: it uses the framework the same way an outside project would.
- It also uses the shared admin (once built), like every project.

### Admin: shared code, one admin per project

There is **no central admin** for all projects. The admin is **shared code** provided by the framework:

- **Backend:** admin endpoints in `spring-boot-starter`, under their own prefix (`/_admin/`).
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
    ├── backend/       (the app every request goes through — Spring Boot 4, Java 25, Maven)
    │   └── Dockerfile
    └── db/            (SQL: migrations, functions, policies, seeds)
```

- `frontend` — talks only to `backend`, over HTTP. The framework does not depend on a specific frontend technology: Angular is the default, but React, Vue, a mobile app or anything else that can make HTTP calls works the same way.
- `backend` — see [backend.md](backend.md).
- `db` — see [database-structure.md](database-structure.md).
- `compose.yaml` and `Dockerfile`s — see [Docker](development-and-testing.md#docker).
- `.env` / `.env.example` and ports — see [configuration.md](configuration.md).

## Later (not in the POC)

- **Admin** (see [Admin: shared code, one admin per project](#admin-shared-code-one-admin-per-project)). Must be protected separately from the normal API (own login, or IP / Cloudflare Access restriction) and live under its own prefix (e.g. `/_admin/`). Until then, use a database tool (DBeaver, pgAdmin, psql) — locally on the project's DB port, on a server through an SSH tunnel.
- **CLI — as an Nx plugin**, not a separate tool (Nx is already the workspace CLI):
  - **Generators** (create files): `nx g @monobase/nx:project <name>` — folders, starter migrations, `compose.yaml`, `.env` with the next free port block · `nx g @monobase/nx:migration <project> <name>` — correct `V<timestamp>__<name>.sql` · `nx g @monobase/nx:function <project> <name>` (and `policy`) — correct `R__<group>_<order>_<name>.sql` with the next order number.
  - **Targets** (run tasks): `nx run <project>:up`, `nx run <project>:db-reset`, `nx run <project>:codegen` (generate the TypeScript client).
  - **Priority after the POC:** first "create project" (ports + starter files), then "new function / policy" (naming rule).
  - **During the POC:** no CLI — only `demo` exists; files are created by hand, and a few commands live as plain Nx targets or in the README.
- **Deployment** — to be discussed.
