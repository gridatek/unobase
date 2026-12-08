# Development & Testing

> Status: built: everything below runs locally and in CI.

See also: [architecture.md](architecture.md)

## Principles

- **Predictable:** the same setup runs locally (development and tests) and in CI (e.g. GitHub Actions).
- **Real components, no mocks:** PostgreSQL, `backend` and `frontend` are the real ones. Only external services are replaced (with a local stand-in or a mock).
- **Easy to test end-to-end:** from the browser through `frontend` and `backend` to PostgreSQL.
- **Fast:** tests run against the **same database**, without resetting it between runs. Resetting is optional, only if the developer wants it.
- **Each test owns its data:** a test inserts the data it uses (e.g. its own unique user) and reads only that data. It never depends on data from other tests.

## Components

| Component | Real or replaced | Development | Tests (local) | CI |
|---|---|---|---|---|
| **PostgreSQL** | Real — same version as production | Docker | Docker | Docker |
| **Migrations** | Real Flyway (`flyway/flyway` image), run before the backend — see [migrations.md](migrations.md) | Docker (`migrate` service) | Docker | Docker |
| **`backend`** | Real | Local (hot reload) | Local or Docker | Docker |
| **`frontend`** | Real | Local (hot reload) | Local or Docker | Docker |
| **Storage** | Local disk, or **RustFS** (real S3-compatible server) to test the S3 path | Local disk | Local disk or Docker (RustFS) | Docker (RustFS) — both are tested |
| **Email** | **Mailpit** (catches emails, [email.md](email.md)) | Docker | Docker | Docker |
| **Browser for E2E** | Real browser, driven by **Playwright** | — | Local | CI runner |
| **External services** *(later, e.g. payments)* | Mocked — the only exception | Mock | Mock | Mock |

**Docker is required.** Infrastructure (PostgreSQL, Flyway, RustFS, Mailpit) always runs in Docker, so every developer and CI gets exactly the same versions.

## Two ways to run

### 1. Dev mode — infrastructure in Docker, apps local

```text
Docker:  PostgreSQL · migrate (Flyway, runs then exits) · RustFS · Mailpit
Local:   backend · frontend   (hot reload, debugger)
```

For daily development: apps reload instantly on code changes and can be debugged in the IDE. The frontend dev server (http://localhost:10100) forwards the API paths to the backend (`proxy.conf.json`: `/auth`, `/rpc`, `/storage`, `/custom`, `/openapi.json`, `/docs`), like nginx does in Docker. After changing a SQL file, run `unobase migrate`. The backend doesn't need a restart, and it refuses to start while a migration is pending. The serve targets run the backend with **dev mode** on; the Docker images run with it off (see [Dev mode and environment](configuration.md#dev-mode-and-environment)). In dev mode the API documentation is at **http://localhost:10101/docs** (Swagger UI, see [openapi.md](openapi.md)), also linked from the demo app in dev builds; add `COMMENT ON FUNCTION` / `COMMENT ON COLUMN` in SQL files to describe functions and fields there. The **admin frontend** (`npx nx serve admin-frontend`, then http://localhost:10090) shows the project's users and roles, jobs, emails and files ([admin.md](admin.md)). When a function changes, also run `unobase api-types` to update the frontend's TypeScript types (CI checks they are up to date).

### 2. Full Docker mode — everything in Docker

```text
Docker:  PostgreSQL · migrate · RustFS · Mailpit · backend · frontend
```

For CI and E2E runs: `backend` and `frontend` run from the same Docker images as production, so tests check what will actually be deployed. Also usable locally to reproduce a CI run exactly.

Both modes use the **same Docker Compose file** (see [Docker](#docker)).

## Docker

**The services are the framework's,** like Supabase's: one `compose.yaml` in `@unobase/cli` (`framework/packages/cli/compose/`), updated with it and never copied into a project. PostgreSQL, the two migrate services, RustFS, Mailpit, and the project's backend from its image (the `full` profile). The `unobase` command runs it for each project, with:

- **the project's name** (`--project-name`): its own containers and volumes, so every project can run at once;
- **its `unobase/` folder** (`--project-directory`): the project's own paths are from there;
- **its settings**: `unobase/.env`, else `.env.example`;
- **where things are**: the framework's SQL (`@unobase/core`'s `sql/`), the project's `unobase/db/`, and the backend's `Dockerfile` (`backend/`, or `unobase.json`'s `backend`), built from the project, or from this repository's root inside it.

**A project adds its own services**, or changes the framework's, in `unobase/compose.yaml` (and `compose.override.yaml`, e.g. for one machine), which Docker Compose merges on top: the examples' frontends, the demo's Keycloak. A project made by `unobase create` has none.

```text
projects/
└── <project>/
    ├── unobase/
    │   ├── compose.yaml  ← optional: its own services (the frontend…), on top of the framework's
    │   ├── .env
    │   └── db/
    ├── frontend/
    │   └── Dockerfile    ← builds the frontend image
    └── backend/
        └── Dockerfile    ← builds the backend image
```

Any Docker Compose command runs through `unobase compose` (`unobase compose logs backend`, `unobase compose ps`): plain `docker compose` doesn't know the framework's file.

### One file, two modes (Compose profiles)

| Command | Starts | Mode |
|---|---|---|
| `unobase up` | PostgreSQL, then `migrate`, RustFS, Mailpit | Dev mode |
| `unobase up --full` (`--profile full`) | The above + `backend` (+ the project's `frontend`) | Full Docker mode (CI, E2E) |
| `… --profile keycloak` | + Keycloak, a login provider for the demo ([social-login.md](social-login.md#the-demo)) | Optional; on in CI's E2E jobs |

The same files for both modes: they can never drift apart.

*Optional later:* a `tools/docker/` folder at the monorepo root for scripts or base images shared by several projects — not needed yet.

## Where tests run

Tests run in **GitHub Actions** (`.github/workflows/ci.yml`), on every push to `main` and every pull request:

| Job | What it does |
|---|---|
| **TypeScript** | Builds the client (`framework/packages/client`) and typechecks it and the tests |
| **Backend** | Typechecks the backend packages (`framework/packages/core`, the pieces and the framework adapters), runs their unit tests, then their integration tests, one package at a time: a real PostgreSQL (Testcontainers) migrated by the real `flyway/flyway` image with the demo's `unobase/db/` folder, checking that the backend computes the same checksums as Flyway and accepts and refuses the same databases; then the endpoints (auth, RPC, storage, access rules) on a real server, a backend with only some pieces, the same scenario in Hono, Express and Fastify, and the S3 store against a real RustFS |
| **E2E** (×2) | Starts the full stack with `unobase compose --profile full up`, then runs the Playwright **API** tests (black-box HTTP, language-neutral; every response is checked against `framework/packages/openapi/spec/openapi.yaml`, see [openapi.md](openapi.md)), **client** tests (the TypeScript client in Node) and **browser** tests — with **local** storage and with **S3** storage (RustFS). The S3 runs also list the bucket through the S3 API to check files really landed there. |
| **E2E (external mode)** | The demo in external mode, Keycloak as its login server, and a second frontend: login, single sign-on, logout |
| **E2E (company apps)** | `projects/accounts` (the login server) and `projects/shop` (external mode), each its own Compose stack, the shop reaching accounts through the host; then `projects/company-e2e`: the user's journey across both ([limits.md](limits.md)) |

> **Why RustFS, not MinIO:** MinIO's GitHub repository is archived and its Docker image is no longer published. RustFS is an actively maintained, Apache-2.0, S3-compatible server designed as a MinIO drop-in.

## Test levels

| Level | What it tests | Runs against |
|---|---|---|
| **Database** | SQL functions and RLS policies (e.g. "user A cannot read user B's projects") | PostgreSQL |
| **API** | Real HTTP calls to `backend` (signup, login, `/rpc/...`, storage) | `backend` + PostgreSQL |
| **E2E** | A real browser clicking through the real app | `frontend` + `backend` + PostgreSQL |

## Test data

- The database is migrated by the `migrate` step (see [migrations.md](migrations.md)) and **reused across runs** — no reset by default.
- **Backend integration tests** (Testcontainers) start PostgreSQL, then a Flyway container with the project's `unobase/db/` folder, then the app: the same image and settings as Compose.
- **Reset is optional**, if the developer wants a clean database: `unobase db-reset` (deletes the Docker volumes), then `unobase up`.
- Each test **creates its own data** (e.g. a unique user `test-<random>@example.com`) and reads only that data.
- Tests never assume global state: ❌ "there are exactly 3 projects" — ✅ "*my* user has the 3 projects *I* created".
- Because each user only sees their own rows (RLS), a test logged in as its own fresh user is naturally isolated — tests can also run **in parallel**.
