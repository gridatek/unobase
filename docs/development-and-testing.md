# Development & Testing

> Status: draft. Tool choices marked *(to decide)* are not final.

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
| **`backend`** | Real | Local (hot reload) | Local or Docker | Docker |
| **`frontend`** | Real | Local (hot reload) | Local or Docker | Docker |
| **Storage** | Local disk, or **MinIO** (real S3-compatible server) to test the S3 path | Local disk | Local disk or Docker (MinIO) | Docker (MinIO) |
| **Email** *(later)* | **Mailpit** (catches emails) | Docker | Docker | Docker |
| **Browser for E2E** | Real browser — *(to decide, e.g. Playwright)* | — | Local | Docker / CI runner |
| **External services** *(later, e.g. payments)* | Mocked — the only exception | Mock | Mock | Mock |

**Docker is required.** Infrastructure (PostgreSQL, MinIO, Mailpit) always runs in Docker, so every developer and CI gets exactly the same versions.

## Two ways to run

### 1. Dev mode — infrastructure in Docker, apps local

```text
Docker:  PostgreSQL · MinIO · (Mailpit)
Local:   backend · frontend   (hot reload, debugger)
```

For daily development: apps reload instantly on code changes and can be debugged in the IDE.

### 2. Full Docker mode — everything in Docker

```text
Docker:  PostgreSQL · MinIO · (Mailpit) · backend · frontend
```

For CI and E2E runs: `backend` and `frontend` run from the same Docker images as production, so tests check what will actually be deployed. Also usable locally to reproduce a CI run exactly.

Both modes use the **same Docker Compose file** (see [Docker](#docker)).

## Docker

Docker files live **in each project**, since each project has its own database and services:

```text
projects/
└── <project>/
    ├── compose.yaml      ← Docker Compose for this project
    ├── frontend/
    │   └── Dockerfile    ← builds the frontend image
    ├── backend/
    │   └── Dockerfile    ← builds the backend image
    └── db/
```

- **`compose.yaml`** — the current standard name; Docker Compose finds it automatically, so `docker compose up` works without `-f`. (`docker-compose.yml` is the older, legacy name.)
- **`Dockerfile`** — one inside each app folder.

### One file, two modes (Compose profiles)

| Command | Starts | Mode |
|---|---|---|
| `docker compose up` | PostgreSQL, MinIO, (Mailpit) | Dev mode |
| `docker compose --profile full up` | The above + `backend` + `frontend` | Full Docker mode (CI, E2E) |

One file means the two modes can never drift apart.

*Optional later:* a `tools/docker/` folder at the monorepo root for scripts or base images shared by several projects — not needed for the POC.

## Where tests run

Tests run in **GitHub Actions** (`.github/workflows/ci.yml`), on every push to `main` and every pull request:

| Job | What it does |
|---|---|
| **Backend** | `./mvnw verify` — builds the framework and the demo backend, then runs integration tests against a real PostgreSQL (Testcontainers) |
| **E2E** | Starts the full stack with `docker compose --profile full up`, then runs the Playwright **API** tests (black-box HTTP, language-neutral) and **browser** tests |

> POC note: MinIO is not in the Compose setup yet, so the S3 storage path is not covered by CI; storage tests use local disk.

## Test levels

| Level | What it tests | Runs against |
|---|---|---|
| **Database** | SQL functions and RLS policies (e.g. "user A cannot read user B's projects") | PostgreSQL |
| **API** | Real HTTP calls to `backend` (signup, login, `/rpc/...`, storage) | `backend` + PostgreSQL |
| **E2E** | A real browser clicking through the real app | `frontend` + `backend` + PostgreSQL |

## Test data

- The database is migrated once and **reused across runs** — no reset by default.
- **Reset is optional**, via a command, if the developer wants a clean database.
- Each test **creates its own data** (e.g. a unique user `test-<random>@example.com`) and reads only that data.
- Tests never assume global state: ❌ "there are exactly 3 projects" — ✅ "*my* user has the 3 projects *I* created".
- Because each user only sees their own rows (RLS), a test logged in as its own fresh user is naturally isolated — tests can also run **in parallel**.
