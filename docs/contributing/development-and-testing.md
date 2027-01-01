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
| **Migrations** | Real Flyway, run before the backend — see [migrations.md](../database/migrations.md) | Its command line (`unobase migrate`) | The same; Docker in the integration tests | The same as the tests |
| **`backend`** | Real | Local (hot reload) | Local | CI runner (Node) |
| **`frontend`** | Real | Local (hot reload) | Local | CI runner (the build, served by `tools/serve-frontend.ts`) |
| **Storage** | Local disk, or **RustFS** (real S3-compatible server) to test the S3 path | Local disk | Local disk or Docker (RustFS) | Docker (RustFS) — both are tested |
| **Email** | **Mailpit** (catches emails, [email.md](../features/email.md)) | Docker | Docker | Docker |
| **Browser for E2E** | Real browser, driven by **Playwright** | — | Local | CI runner |
| **External services** *(later, e.g. payments)* | Mocked — the only exception | Mock | Mock | Mock |

**Docker is required, for the services only.** PostgreSQL, RustFS and Mailpit always run in Docker, so every developer and CI gets exactly the same versions. Flyway's version is the CLI's.

## How it runs

### Services in Docker, apps on the machine

```text
Docker:  PostgreSQL · RustFS · Mailpit
Local:   Flyway (unobase migrate) · backend · frontend   (hot reload, debugger)
```

For daily development: apps reload instantly on code changes and can be debugged in the IDE. The frontend dev server (http://localhost:10100) forwards `/api` to the backend (`proxy.conf.json`). After changing a SQL file, run `unobase migrate`: the backend doesn't need a restart. The serve targets run the backend with **dev mode** on; CI runs it with it off (see [Dev mode and environment](../get-started/configuration.md#dev-mode-and-environment)). In dev mode the API documentation is at **http://localhost:10101/api/docs** (Swagger UI, see [openapi.md](../database/openapi.md)), also linked from the demo app in dev builds; add `COMMENT ON FUNCTION` / `COMMENT ON COLUMN` in SQL files to describe functions and fields there. The project's users, jobs, emails and files are at `/api/admin` for an admin ([admin.md](../features/admin.md)).

**No Docker for the apps:** no Dockerfiles, no full Docker mode. CI runs the same way: the services in Docker, the backend with Node (`tools/start-backend.sh`: `unobase backend-config` and `unobase build`, then the backend) and the built frontend (`tools/serve-frontend.ts`, which serves `config.json` and, for the demo, forwards the API paths like the dev server). A deployment builds its own image ([deployment.md](../deploy/README.md)).

**TypeScript's project references** (`references` in a `tsconfig.json`) are written by hand: Nx's sync of them is off (`sync` in `nx.json`). It expects every package to be built with `tsc --build`, and the references it adds break the website's build and the npm packages'.

## Docker

**Unobase defines the local services** in one `compose.yaml` in `@unobase/cli` (`framework/packages/cli/compose/`), updated with it and never copied into a project. PostgreSQL, RustFS and Mailpit, and two migrate services (used with [`migrate.runner: docker`](../database/migrations.md#two-runners-migraterunner)): never the project's apps. The `unobase` command runs it for each project, with:

- **the project's name** (`--project-name`): its own containers and volumes, so every project can run at once;
- **its `unobase/` folder** (`--project-directory`): the project's own paths are from there;
- **its local settings**, from `unobase/unobase-local.yaml`, as variables (no file is written);
- **where the SQL is**: the framework's (`@unobase/core`'s `sql/`) and the project's `unobase/db/`.

**A project adds its own services**, or changes the framework's, in `unobase/compose.yaml` (and `compose.override.yaml`, e.g. for one machine), which Docker Compose merges on top. None of the examples has one, nor a project started by `unobase init`.

PostgreSQL's image is `postgres:19` with one more package, the old names of the time zones ([dates.md](../database/dates.md)), built by the first `unobase up`. To use another one, set it: it is downloaded, and nothing is built.

```yaml
services:
  postgres:
    image: pgvector/pgvector:pg19
```

```text
projects/
└── <project>/
    ├── unobase/
    │   ├── compose.yaml  ← optional: its own services, on top of the framework's
    │   ├── keycloak/     ← optional: its Keycloak realms (--profile keycloak)
    │   ├── unobase.yaml, unobase-local.yaml
    │   └── db/
    ├── frontend/
    └── backend/
```

Any Docker Compose command runs through `unobase compose` (`unobase compose logs postgres`, `unobase compose ps`): plain `docker compose` doesn't know the framework's file.

### Profiles

| Command | Starts | When |
|---|---|---|
| `unobase up` | PostgreSQL, RustFS, Mailpit, then the migrations | Always |
| `unobase compose --profile keycloak up -d` | Keycloak, with the project's realms (`unobase/keycloak/`), on its port `…07`: a login provider or a login server to try ([social-login.md](../auth/social-login.md#the-demo)) | Optional; on in CI's demo E2E jobs |

## Where tests run

Tests run in **GitHub Actions** (`.github/workflows/ci.yml`), on every push to `main` and every pull request:

| Job | What it does |
|---|---|
| **TypeScript** | Builds and typechecks every project, its tests too |
| **Website** | The built unobase.dev, in Playwright: desktop, phones and tablet |
| **Backend** | Runs every project's unit tests, then the integration tests of the backend packages (`framework/packages/core`, the features and the framework adapters), one package at a time: a real PostgreSQL (Testcontainers) migrated by the real `flyway/flyway` image with the demo's `unobase/db/` folder, checking that the startup check (for tests) computes the same checksums as Flyway and accepts and refuses the same databases; then the endpoints (auth, RPC, storage, access rules) on a real server, a backend with only some features, the same scenario in Hono, Express, Fastify and NestJS, and the S3 store against a real RustFS |
| **E2E** (×2) | Starts the services (`unobase up`), the backend and the built frontend on the runner, then runs the Playwright **API** tests (black-box HTTP, language-neutral; every response is checked against `framework/packages/openapi/spec/openapi.yaml`, see [openapi.md](../database/openapi.md)), **client** tests (the TypeScript client in Node) and **browser** tests — with **local** storage and with **S3** storage (RustFS). The S3 runs also list the bucket through the S3 API to check files really landed there. |
| **E2E (external mode)** | The demo in external mode, Keycloak as its login server, and a second frontend: login, single sign-on, logout |
| **E2E (company apps)** | `projects/accounts` (the login server), `projects/shop`, `projects/helpdesk` and `projects/partner` (external mode), each with its own services, their backends and frontends on the runner; then `projects/company-e2e`: the user's journey across them ([limits.md](limits.md)), the dashboards of the shop and the helpdesk (`projects/dashboard`), and the page that lists them (`projects/meta-dashboard`) |
| **E2E (React)** | `projects/react`, its services, backend (in dev mode, with the API's documentation) and built frontend on the runner: Better Auth UI's own pages (sign up, log in, usernames, a forgotten password, two-factor, settings, organizations, the users' admin) on Unobase's endpoints |
| **E2E (dashboard)** | `projects/dashboard`, the same way: its environments (which one a page is about, the way to the others), its pages (overview, users, jobs, emails, files, tables), the login (a forgotten password, two-factor, passkeys) and the user's own account |
| **E2E (game)** | `projects/game`, the same way: guests who play, visitors who watch, a guest who signs up and stays the same player, and apps that send what they want |
| **E2E (blogs)** | `projects/blog` (Angular) and `projects/blog-react`, each its services on the runner, and its one server from a copy of the build outside the repository, as deployed: the pages as the server sends them, without JavaScript, then the browser taking over, the API, an account made and its password forgotten, an author whose account an admin makes, and one who writes, changes and deletes a post |
| **New project** | `unobase init` in a new folder, its services in Docker and a builder's backend on the runner |
| **Standalone project** | The packages as published, from a local registry (Verdaccio): a builder's repository outside this one, `unobase init` and a backend, started, then used |

> **Why RustFS, not MinIO:** MinIO's GitHub repository is archived and its Docker image is no longer published. RustFS is an actively maintained, Apache-2.0, S3-compatible server designed as a MinIO drop-in.

## Test levels

**What goes through the database or HTTP is tested for real,** in an integration test (`*.it.ts`) or an E2E test, with no unit test of the same thing next to it: a fake hides mistakes. A unit test (`*.test.ts`, no Docker) is for what only handles files, text or values, or for a failure no container shows. No test reads a source, a setting or a page of the docs to look for a line: it runs what the line is for.

| Level | What it tests | Runs against |
|---|---|---|
| **Unit** | Files, text and values: the settings, what `unobase init` writes, the generated types | Nothing |
| **Database** | SQL functions and RLS policies (e.g. "user A cannot read user B's projects") | PostgreSQL |
| **API** | Real HTTP calls to `backend` (signup, login, `/api/rpc/...`, storage) | `backend` + PostgreSQL |
| **E2E** | A real browser clicking through the real app | `frontend` + `backend` + PostgreSQL |

## Test data

- The database is migrated by the `migrate` step (see [migrations.md](../database/migrations.md)) and **reused across runs** — no reset by default.
- **Backend integration tests** (Testcontainers) start PostgreSQL, then a Flyway container with the project's `unobase/db/` folder, then the app: the same Flyway image and settings as Compose.
- **The openapi package's integration tests also need a browser and the network:** `docs.it.ts` opens Swagger UI (`/api/docs`) in Chromium, which loads its files from jsDelivr. Install it once with `npx playwright install chromium`; CI's backend job does.
- **Reset is optional**, if the developer wants a clean database: `unobase db-reset` (deletes the Docker volumes and the uploaded files), then `unobase up`.
- Each test **creates its own data** (e.g. a unique user `test-<random>@example.com`) and reads only that data.
- Tests never assume global state: ❌ "there are exactly 3 projects" — ✅ "*my* user has the 3 projects *I* created".
- Because each user only sees their own rows (RLS), a test logged in as its own fresh user is naturally isolated — tests can also run **in parallel**.
