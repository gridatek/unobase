# Node Backend

> Status: decided, not built yet. These decisions guide the implementation in `framework/backend-node`.

See also: [backend.md](backend.md) · [migrations.md](migrations.md) · [architecture.md](architecture.md#multi-language-backends-future)

## Purpose: cheaper and simpler deployment

The Node backend is a second `backend` runtime. Its reason to exist is **deployment**: a Node server needs much less memory than a JVM, so it runs on the cheapest instances and plans.

| | Spring Boot (JVM) | Node |
|---|---|---|
| Memory at idle | ~250–400 MB | ~50–80 MB |
| Startup | Seconds | Under a second |
| Fits on | 1 GB+ instances | 256–512 MB instances, free or cheapest plans |
| Image | JRE + jar (~200+ MB) | node-alpine + app (~60–80 MB) |

It implements the same contract as the Java backend: the same HTTP API, Postgres conventions and environment variables. The `db/` folder, the database, the frontend and the TypeScript client don't change. The Java backend stays: you choose which backend a project runs.

**In production, the server only runs Node.** Flyway, which needs Java, runs in GitHub Actions before each deploy, never on the production server. See [migrations.md](migrations.md).

## Migrations

The Node backend follows the [migration rule for all backends](migrations.md): Flyway runs **before** the app starts, never inside it.
- **Local development and CI:** a `migrate` service in Docker Compose runs first.
- **Production:** a GitHub Actions step runs before the deploy.
- **The app itself only checks** at startup that nothing is pending, and refuses to start otherwise.

The Node backend needs nothing Node-specific for migrations, apart from that startup check. It compares its `db/` files with Flyway's history table using Flyway's checksum, read-only.

## Proving the two backends match

- **Shared black-box tests:** Playwright `api`, `client` and `ui` run against each backend. CI grows from 2 to 4 E2E jobs: Java or Node × local or S3 storage.
- **Same database, both backends:** migrate once, then start either backend on that database. Both must start (nothing pending) and pass the same tests.

## Still open

- HTTP framework (Fastify or Hono), running TypeScript natively on Node 26 or compiling it, and the project layout (`projects/demo/backend-node` next to `backend`).
- Where the production database lives (managed Postgres or the same VPS): part of the deployment discussion.
