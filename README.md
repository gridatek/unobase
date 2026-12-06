# Unobase

A framework to **build apps faster** and **share code between projects**: one backend app and one PostgreSQL database per project, with business logic in SQL functions exposed automatically as an API.

> Status: not released yet, but the base features are built, each in both backends (Java and Node) and tested end to end in CI: authentication, SQL functions as an API (or moved to code), migrations, storage (private and public files), realtime, background jobs, email (with email verification and password reset), roles, OpenAPI with typed client calls. The client is on npm (`@unobase/client`).

## What's in the repository

```text
framework/backend-java/          Java backend library: unobase-spring-boot-starter (Spring Boot 4, Java 25)
framework/backend-node/          Node backend library: @unobase/server (Hono, TypeScript)
framework/client/                TypeScript client (@unobase/client), browser + Node
framework/cli/                   The unobase command (@unobase/cli): create, run and grow a project
framework/sql/                   The framework's SQL (auth, storage, realtime, jobs, email), applied before each project's
projects/demo/                   Example project built with Unobase
  ├── db/                        The project's SQL: migrations, functions, policies, seeds
  ├── api/                       The project's own OpenAPI spec (custom endpoints)
  ├── backend/                   Spring Boot app using the starter
  ├── backend-node/              The same backend on Node, using @unobase/server
  ├── frontend/                  Angular app
  ├── e2e/                       Playwright API, client + browser tests
  └── compose.yaml               PostgreSQL + RustFS (S3) + Mailpit (+ backend + frontend with --profile full)
```

## Tests

Tests run in **GitHub Actions** on every push and pull request (`.github/workflows/ci.yml`):

- **Backend:** `./mvnw verify` — integration tests against a real PostgreSQL (Testcontainers).
- **TypeScript:** builds and typechecks the client and the tests.
- **Node backend:** typecheck, unit tests, and integration tests (startup check, endpoints, S3) against a real PostgreSQL migrated by the Flyway image and a real RustFS.
- **E2E:** the full stack in Docker Compose, then Playwright API, client and browser tests: with the Java or the Node backend, each with local storage and with S3 (4 jobs).
- **Shared database:** Java, then Node, then Java again on the same database and storage, each checking the users, data and files the other created.
- **New project:** `unobase create` with each backend, started in Docker; signup, login, and a migration and function added with `unobase new`.
- **Standalone project:** the npm packages as published, from a local registry: `npx @unobase/cli create` outside the repository, its image built and started, then used.

## Running locally (requires Docker, Java 25, Node 26+)

```bash
npm ci
cp projects/demo/.env.example projects/demo/.env
npx nx run demo:up                 # = unobase up: PostgreSQL + RustFS + Mailpit in Docker, then migrations (Flyway)
npx nx run demo-backend:serve      # backend on http://localhost:10101 (Java)
# or: npx nx run demo-backend-node:serve   (the same backend on Node)
npx nx run demo-frontend:serve     # frontend on http://localhost:10100
```

After changing SQL files: `npx nx run demo:migrate`. Every project task is a [`unobase` command](docs/cli.md) (`cd projects/demo && npx unobase help`); the Nx targets just call it.

Or everything in Docker: `npx nx run demo:up-full`, then open http://localhost:10100. Set `UB_BACKEND_APP=backend-node` in `projects/demo/.env` to run the Node backend there.

## Docs

- [Architecture](docs/architecture.md) — vision, goals, workspace and project structure
- [The unobase command](docs/cli.md) — create a project (`npx @unobase/cli create my-app`), run it (up, migrate, dev, api-types) and create SQL files with the next number
- [Backend](docs/backend.md) — Spring Boot 4, Java 25, Maven; auto-exposed SQL functions + custom endpoints
- [Migrations](docs/migrations.md) — Flyway before the app starts, for every backend; the framework's SQL, then the project's; startup check
- [Node backend](docs/backend-node.md) — a second backend, for cheaper deployment: Hono, TypeScript run by Node, postgres.js (built; CI tests it against the same E2E tests as Java)
- [Database structure](docs/database-structure.md) — Flyway folders, Postgres schemas, naming rules
- [Authentication](docs/authentication.md) — email + password, passing the user to PostgreSQL (RLS)
- [Social login](docs/social-login.md) — design: Google, Facebook, Apple, Microsoft, GitHub, any OpenID Connect provider
- [Passwordless login](docs/passwordless.md) — design: email link or code, passkeys
- [Two-factor authentication](docs/two-factor.md) — design: authenticator app codes, recovery codes, required for some roles
- [External authentication](docs/external-auth.md) — design: one Keycloak account for several apps (`UB_AUTH_MODE=external`)
- [Storage](docs/storage.md) — private and public files (e.g. a profile picture, read straight from the storage), size and type limits, local disk or S3-compatible
- [OpenAPI](docs/openapi.md) — the API spec: fixed endpoints written by hand, SQL functions generated from PostgreSQL; Swagger UI at http://localhost:10101/docs in dev mode, and TypeScript types generated from the database (`nx run demo:api-types`)
- [Realtime](docs/realtime.md) — events from SQL over SSE (stored, resumable) and live channels over WebSocket (broadcast, presence) (built)
- [Background jobs](docs/jobs.md) — enqueued from SQL with the change, handlers in SQL or code, retries, cron schedules, run by every instance; PostgreSQL only (built)
- [TypeScript client](docs/client.md) — `@unobase/client`: auth, typed SQL functions, storage
- [Development & testing](docs/development-and-testing.md) — real components, Docker, test data
- [Configuration](docs/configuration.md) — ports and environment variables
- [Deployment](docs/deployment.md) — the frontend: one build for every environment (`config.json`), any static host, the API on the same origin or its own (CORS); backend and database to be discussed
- [Email](docs/email.md) — from SQL or code, as background jobs, over SMTP; Mailpit catches them locally (built)
