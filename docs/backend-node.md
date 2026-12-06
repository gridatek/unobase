# Node Backend

> Status: built (all four steps of the [implementation order](#implementation-order)). CI runs the same E2E tests against both backends, and both on one database. Ready to publish to npm, with the `unobase` command ([cli.md](cli.md#publishing)); not yet: production deployment. Code: `framework/backend-node` (npm package `@unobase/server`).

See also: [backend.md](backend.md) · [migrations.md](migrations.md) · [architecture.md](architecture.md#multi-language-backends)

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

- **Shared black-box tests:** Playwright `api`, `client` and `ui` run against each backend. CI has 4 E2E jobs: Java or Node × local or S3 storage. Each job also checks, in the backend's log, that the expected backend is the one running.
- **Same database, both backends** (CI job `shared-database`): one stack, one database, one storage volume, and the backend is switched in between (`tests/switch/shared-database.spec.ts`):
  1. **Java** creates user A, with a project and a file.
  2. **Node** checks A: its session token, its password, its project (RLS), `/custom/project-stats`, its file. Then it creates user B.
  3. **Java** checks B the same way, and A again.

  So each backend reads the sessions, password hashes, rows and files the other one wrote. Both images run as the same user id (10001), so they can write to the shared storage volume.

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

**Publishing to npm (later):** Node does not run TypeScript files inside `node_modules`, so a published `@unobase/server` will need a compile step at publish time (to `dist/`, like the client). The app itself still runs its `.ts` files directly. Until then the package is `private` and used only through npm workspaces.

## Layout

The same split as Java: a framework package, and a small app in each project.

```text
framework/backend-node/          @unobase/server: the framework (like the Spring Boot starter)
projects/demo/backend-node/      the demo app: a few lines that start the server, plus custom routes
```

- **npm workspaces**, like the client: the demo uses the local framework code.
- **Nx targets:** `backend-node` (the framework): `typecheck`, `test` (unit tests, no Docker), `integration-test` (real PostgreSQL, Flyway and RustFS, needs Docker). `demo-backend-node` (the app): `serve` (Node `--watch`, reloads on changes to the app or the framework), `typecheck`, `docker-build`.
- **The app** (`projects/demo/backend-node/src/main.ts`) calls `start()` with the project's local defaults (the same as the Java backend's `application.yml`) and adds its own routes, like `/custom/project-stats`. Each route is described in the project spec (`projects/demo/api/openapi.yaml`, `UB_API_LOCATION`), shared with the Java backend; in dev mode the server warns about routes and operations that don't match ([openapi.md](openapi.md#custom-endpoints-the-projects-own-spec)). Throw `ApiError` (e.g. `ApiError.notFound('No such project')`) for the usual JSON error.
- **Docker image** (`projects/demo/backend-node/Dockerfile`): `node:26-alpine`, the TypeScript source and only the production dependencies (7 packages, about 3 MB). No build step. Same paths, port (8080), health check, storage folder and user id (10001) as the Java image.
- **Docker Compose:** the same `backend` service builds either image: `UB_BACKEND_APP=backend` (Java, default) or `UB_BACKEND_APP=backend-node` in `.env`. The service name, port, variables and `migrate` dependency don't change, so the frontend's proxy and the tests work with either backend. (This replaces the idea of a second service chosen by a profile: one variable is simpler, and nothing else has to know which backend runs.)

## Compatibility with the Java backend

The same database must work with both backends: a user created through Java can log in through Node, and the other way round. These details must match exactly:

| What | Rule |
|---|---|
| **Password hashes** | Spring stores `{bcrypt}$2a$10$…`. Node removes the `{bcrypt}` prefix to check a hash, and adds it when writing one (`{bcrypt}$2b$10$…`, which Spring accepts: checked with Spring Security 7.2). A test logs in with a hash made by Spring. |
| **Session tokens** | 32 random bytes, base64url without padding. Only the SHA-256 hash (hex) is stored. Read from `Authorization: Bearer` first, then the session cookie. |
| **Request roles** | Each request runs in a transaction with `SET LOCAL ROLE anon` or `authenticated` and `set_config('app.user_id', …, true)`, like `UnobaseDb.java`. |
| **Migration check** | Flyway's checksum: CRC32 of the file's lines without their line endings, with a byte order mark at the start removed. That equals the CRC32 of the text with every `\r` and `\n` removed, as a signed 32-bit integer. Unit tests pin values computed by Flyway 13.13 itself; an integration test compares with the checksums Flyway stored, for every file in `db/`. Also refuses to start if a table exists in `public`. |
| **HTTP API** | Same endpoints, status codes and error body (`{error, message}`), checked by the shared Playwright tests. RPC results are written as JSON by PostgreSQL in both backends, so they are identical. |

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

Callbacks (`framework/sql/callbacks`) are not migrations and are not checked.

## Endpoints

The same endpoints as the Java backend ([backend.md](backend.md#endpoints-provided-by-the-framework)), ported file by file:

| Code | Java equivalent |
|---|---|
| `src/rpc/` (registry, SQL call, route) | `FunctionRegistry`, `RpcFunction`, `RpcController` |
| `src/auth/` (passwords, tokens, service, routes) | `AuthService`, `AuthController`, `SessionAuthenticationFilter` |
| `src/storage/` (local and S3 stores, routes) | `LocalFileStore`, `S3FileStore`, `StorageController` |
| `src/errors.ts` (PostgreSQL error → status) | `ApiExceptionHandler` |
| `src/app.ts` (who is calling, access rules) | `UnobaseAutoConfiguration` security rules |

- **Access rules:** signup, login, logout, `/rpc/*` and health are open; everything else, including the project's own routes, needs a session (401 otherwise). A project adds routes with `start({ configure: (app, { db }) => … })`, reads the user with `requireUser(c)` (or `requireRole(c, 'admin')`, [roles](authentication.md#roles)) and runs SQL as that user with `db.asUser(user.id, …)`.
- **Uploads:** at most `UB_STORAGE_MAX_FILE_SIZE_MB` (10 MB by default; 413 above), of the types `UB_STORAGE_ALLOWED_TYPES` lists (415 otherwise), like the Java backend ([storage.md](storage.md#limits)).
- **Small differences** that the Playwright tests don't depend on: an unknown path answers 404 `{"error":"not_found"}` (and a wrong method also 404) where Spring answers 405 or its own error body; a malformed auth body or a missing upload field gets an `invalid_body` / `missing_file` code where Spring gives a generic 400.
- **Exposed functions** are read from the catalog and cached, as in the Java backend. In dev mode, at most once a second, both backends look at the latest entry of Flyway's history table and reload the list if a migration ran, so new and changed functions are exposed after `migrate` without a restart. Otherwise the list is read once. See [Dev mode and environment](configuration.md#dev-mode-and-environment).

## Implementation order

1. **Foundations** *(built)*: framework skeleton, configuration from environment variables, database pool, migration check (with the checksum test), public-schema guard, `/actuator/health`.
2. **Endpoints** *(built)*: RPC (find the exposed functions, call them), then auth (signup, login, logout, me), then storage (local and S3).
3. **Running it** *(built)*: the demo app, a Dockerfile and the Compose service.
4. **CI** *(built)*: 4 E2E jobs (Java or Node × local or S3), plus the job where both backends take turns on the same database.

## Still open

- Where the production database lives (managed Postgres or the same VPS): part of the deployment discussion.
