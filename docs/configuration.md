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
| MinIO (S3 API) | base + 3 | 10103 | 10203 |
| MinIO (console) | base + 4 | 10104 | 10204 |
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

### Example — project 2

```text
PROJECT_NAME=billing
FRONTEND_PORT=10200
BACKEND_PORT=10201
DB_PORT=10202
DB_NAME=billing
DB_USER=billing
DB_PASSWORD=local-only-password
STORAGE_TYPE=local
```

The full list of variables will be defined as components are designed.

## To decide later

**Frontend backend URL:** the frontend needs to know the `backend` URL, and Angular normally bakes it in at build time. To use the same Docker image in every environment, the frontend should read it **at startup** instead (e.g. from a small config file generated when the container starts).
