# Node Backend

> Status: step 1 of the [implementation order](#implementation-order) is built (foundations: configuration, database pool, startup check, health endpoint). Steps 2–4 are not built yet. Code: `framework/backend-node` (npm package `@monobase-dev/server`).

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

## Technology

| Need | Choice | Why |
|---|---|---|
| HTTP | **Hono** (on Node with `@hono/node-server`) | Very small, almost no dependencies, web-standard `Request`/`Response`, cookies and uploads built in. Also runs on Bun, Deno and serverless platforms, which keeps cheaper hosting options open. The backend is a thin HTTP layer (the logic is in SQL), so Fastify's extra features would add little. |
| TypeScript | **Run directly by Node 26** (type stripping), no build | No build step and no `dist/`. The image is `node:26-alpine` + source + `node_modules`. Types are checked with `tsc --noEmit` in CI. |
| PostgreSQL | **`postgres`** (postgres.js) | No dependencies, fast, easy transactions, safe SQL templates |
| Passwords | **`bcryptjs`** | Reads and writes the same hashes as Spring (see below) |
| S3 | **`aws4fetch`** | Very small. The full AWS SDK is heavy for three operations (put, get, delete). |
| Migration check | **`node:zlib` `crc32`** | Built in, no dependency |

Because TypeScript runs directly, only syntax that can simply be removed is allowed: no `enum`, no `namespace`, no constructor parameter properties. The compiler setting `erasableSyntaxOnly` enforces this. Imports name the `.ts` file (`./config.ts`).

**Publishing to npm (later):** Node does not run TypeScript files inside `node_modules`, so a published `@monobase-dev/server` will need a compile step at publish time (to `dist/`, like the client). The app itself still runs its `.ts` files directly. Until then the package is `private` and used only through npm workspaces.

## Layout

The same split as Java: a framework package, and a small app in each project.

```text
framework/backend-node/          @monobase-dev/server: the framework (like the Spring Boot starter)
projects/demo/backend-node/      the demo app: a few lines that start the server, plus custom routes
```

- **npm workspaces**, like the client: the demo uses the local framework code.
- **Nx targets:** `typecheck`, `test` (unit tests, no Docker), `integration-test` (real PostgreSQL and the real Flyway image, needs Docker): built. `serve` (Node `--watch`) and `docker-build` come with step 3.
- **Docker Compose:** a `backend-node` service next to `backend`, with the same environment variables, also waiting for `migrate`. A Compose profile chooses which backend runs.

## Compatibility with the Java backend

The same database must work with both backends: a user created through Java can log in through Node, and the other way round. These details must match exactly:

| What | Rule |
|---|---|
| **Password hashes** | Spring stores `{bcrypt}$2a$10$…`. Node removes the `{bcrypt}` prefix to check a hash, and adds it when writing one. |
| **Session tokens** | 32 random bytes, base64url without padding. Only the SHA-256 hash (hex) is stored. Read from `Authorization: Bearer` first, then the session cookie. |
| **Request roles** | Each request runs in a transaction with `SET LOCAL ROLE anon` or `authenticated` and `set_config('app.user_id', …, true)`, like `MonobaseDb.java`. |
| **Migration check** | Flyway's checksum: CRC32 of the file's lines without their line endings, with a byte order mark at the start removed. That equals the CRC32 of the text with every `\r` and `\n` removed, as a signed 32-bit integer. Unit tests pin values computed by Flyway 13.13 itself; an integration test compares with the checksums Flyway stored, for every file in `db/`. Also refuses to start if a table exists in `public`. |
| **HTTP API** | Same endpoints, status codes and error body (`{error, message}`), checked by the shared Playwright tests. |

## Startup check rules

The Node check applies the rules of Flyway's `validate` with its default settings, so both backends accept and refuse the same databases (`src/migrations/check.ts`):

| Found | Result |
|---|---|
| A `V` script not in the history (even below the latest applied version) | Pending migration |
| A `V` script whose checksum or description differs from the applied one | Edited migration |
| An `R` script never applied, or whose last successful run has another checksum | Pending change |
| An applied script (`V` or `R`) with no local file | Not found locally. Applied `V` versions above every local one are ignored ("future" migrations of a newer release). |
| A row with `success = false` | Failed migration |
| Two `V` scripts with the same version (`1.0` equals `1`) | Duplicate |
| No history table | Never migrated |
| `${…}` in a project script | Refused: only callbacks may use placeholders, because Flyway's checksum of a repeatable script includes the replaced values |

Callbacks (`db/callbacks`) are not migrations and are not checked.

## Implementation order

1. **Foundations** *(built)*: framework skeleton, configuration from environment variables, database pool, migration check (with the checksum test), public-schema guard, `/actuator/health`.
2. **Endpoints:** RPC (find the exposed functions, call them), then auth (signup, login, logout, me), then storage (local and S3).
3. **Running it:** the demo app, a Dockerfile and the Compose service.
4. **CI:** E2E grows from 2 to 4 jobs (Java or Node × local or S3), plus the test where both backends start on the same database.

## Still open

- Where the production database lives (managed Postgres or the same VPS): part of the deployment discussion.
