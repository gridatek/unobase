# Configuration: Ports & Environment Variables

> Status: draft.

See also: [architecture.md](architecture.md) · [development-and-testing.md](development-and-testing.md)

A monorepo can contain **many projects**, and a developer may run several at the same time. Two things must not clash between projects: **ports** and **Docker names**.

## Ports

Each project gets a **project number** (1, 2, 3…) when it is created, and its own **block of ports** derived from it:

```text
base = 10000 + project number × 100
```

| Service | Port | Project 1 | Project 2 |
|---|---|---|---|
| `frontend` | base + 0 | 10100 | 10200 |
| `backend` | base + 1 | 10101 | 10201 |
| PostgreSQL | base + 2 | 10102 | 10202 |
| RustFS (S3 API) | base + 3 | 10103 | 10203 |
| RustFS (console) | base + 4 | 10104 | 10204 |
| Mailpit web *(later)* | base + 5 | 10105 | 10205 |
| Mailpit SMTP *(later)* | base + 6 | 10106 | 10206 |

- **Predictable:** project 2's backend is always on `10201`.
- **No clashes:** all projects can run at the same time.
- **Only host ports change.** Inside Docker, services keep their standard ports (e.g. PostgreSQL stays on `5432` inside its container).

## Docker names

By default, Docker Compose names containers, networks and volumes after the folder. To make sure two projects never share containers or a **database volume**, each project's `compose.yaml` sets an explicit name:

```yaml
name: <project>
```

## Environment variables

- **One `.env` file per project**, next to `compose.yaml`. Docker Compose reads it automatically.
- **`.env.example` is committed** to Git: every variable, with safe local defaults.
- **`.env` is gitignored**: secrets never go into Git.
- **The project generator writes the first `.env`**, including the project's port block.
- **Same variable names in every environment.** Locally, values come from `.env`; in CI and production they come from GitHub secrets or the server. The application code never changes.

```text
<project>/
├── compose.yaml
├── .env.example    (committed)
├── .env            (gitignored)
├── frontend/
├── backend/
└── db/
```

### Variables

| Variable | Purpose | `demo` (project 1) |
|---|---|---|
| `PROJECT_NAME` | Project name | `demo` |
| `FRONTEND_PORT` / `BACKEND_PORT` / `DB_PORT` | Host ports (port block) | `10100` / `10101` / `10102` |
| `DB_NAME` | Database name | `demo` |
| `DB_OWNER_USER` / `DB_OWNER_PASSWORD` | Owner account — used only by the migrate step (`migrate` service, CI), never given to the app | `demo_owner` |
| `DB_APP_USER` / `DB_APP_PASSWORD` | Application account — used by `backend`; created and updated by the `beforeMigrate.sql` callback | `demo_app` |
| `UNOBASE_MODE` | Mode — how the code runs: `dev` or `prod` (default `prod`). See [Mode and environment](#mode-and-environment) | `dev` with Nx serve, `prod` in Docker |
| `UNOBASE_ENV` | Environment — which deployment: `local`, `staging` or `production` (anything else stops the backend); selects `db/seeds/<env>` | `local` |
| `BACKEND_APP` | Which backend runs in full Docker mode: `backend` (Java) or `backend-node` (Node) | `backend` |
| `STORAGE_TYPE` | `local` or `s3` | `local` |
| `S3_PORT` / `S3_CONSOLE_PORT` | Host ports of RustFS (S3 API / web console) | `10103` / `10104` |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` | S3-compatible storage, when `STORAGE_TYPE=s3` | bucket `demo` |
| `S3_CREATE_BUCKET` | Create the bucket on first use (development, CI) | `true` in Compose |
| `AUTH_COOKIE_SECURE` | Session cookie only over HTTPS. Unset: `true` in prod mode, `false` in dev mode | `false` (local stack is plain HTTP) |
| `UNOBASE_API_LOCATION` | Folder of the project spec, `openapi.yaml`: the custom endpoints ([openapi.md](openapi.md#custom-endpoints-the-projects-own-spec)). Java: `unobase.api.location` | `projects/demo/api` (`/app/api` in Docker) |
| `REALTIME_RETENTION_HOURS` | How long realtime events are kept for clients to resume ([realtime.md](realtime.md)) | `24` |

See `projects/demo/.env.example` for a complete example.

## Mode and environment

Two separate settings, because they answer different questions:

| Setting | Question | Values |
|---|---|---|
| **Mode** (`UNOBASE_MODE`) | How does the code run? | `dev`, `prod` |
| **Environment** (`UNOBASE_ENV`) | Which deployment, with which data? | `local`, `staging`, `production` |

They combine freely. The local environment runs both modes, which is why they're separate:

| How it runs | Mode | Environment |
|---|---|---|
| `nx run demo-backend:serve` or `demo-backend-node:serve` (dev mode) | `dev` (set by the serve target) | `local` |
| Full Docker mode, CI and E2E (the production images) | `prod` (set in the image) | `local` |
| Staging server | `prod` | `staging` |
| Production server | `prod` | `production` |

**Mode** changes behavior, the same in both backends:

| | `dev` | `prod` (default) |
|---|---|---|
| Exposed functions | Re-checked at most once a second: after `migrate`, new and changed functions are picked up without a restart | Read once at startup: a deploy restarts the backend |
| Session cookie (`AUTH_COOKIE_SECURE` unset) | Not `Secure` (plain HTTP) | `Secure` (HTTPS only) |
| Unexpected errors (500) | The message is the real error, to help debugging | `Internal error`: no internals sent to the client |
| API documentation (`/openapi.json`, `/docs`) | Served ([openapi.md](openapi.md)) | 404 |

`prod` is the default, so a server that forgets the variable is safe. Only the dev tools (the Nx serve targets) set `dev`.

**Environment** selects data and configuration: the `db/seeds/<env>` folder applied by the migrate step, and the values in each deployment's variables (database, storage, secrets). Only the three names are accepted, so a typo can't silently skip the seeds.

## To decide later

**Frontend backend URL:** the frontend needs to know the `backend` URL, and Angular normally bakes it in at build time. To use the same Docker image in every environment, the frontend should read it **at startup** instead (e.g. from a small config file generated when the container starts).
