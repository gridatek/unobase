# Unobase

A framework to **build apps faster** and **share code between projects**: one backend app and one PostgreSQL database per project, with business logic in SQL functions exposed automatically as an API.

> Status: not released yet, but the base features are built in the Node backend and tested end to end in CI: authentication, SQL functions as an API (or moved to code), migrations, storage (private and public files), realtime, background jobs, email (with email verification and password reset), roles, OpenAPI with typed client calls. The client is on npm (`@unobase/client`).

## What's in the repository

```text
framework/
  ├── packages/                  The libraries, each an npm package (we update them through new versions)
  │   ├── core/                  The backend library: @unobase/core (settings, database, createBackend() with the pieces),
  │   │                          and the framework's SQL (sql/: auth, storage, realtime, jobs, email), applied first
  │   ├── auth/ rpc/ storage/ realtime/ jobs/ email/ openapi/ admin/
  │   │                          The backend's pieces, each a package: @unobase/auth, … (openapi/spec: the OpenAPI
  │   │                          document of the framework's endpoints)
  │   ├── hono/ express/ fastify/
  │   │                          The adapters: the backend in the project's framework, @unobase/hono, …
  │   ├── client/                TypeScript client (@unobase/client), browser + Node
  │   ├── cli/                   The unobase command (@unobase/cli): create, run and grow a project
  │   └── testing/               The framework's test helpers (@unobase/testing, never published)
  └── apps/                      The working apps the framework provides, optional for each project
      ├── admin-frontend/        The admin app (docs/admin.md)
      └── admin-backend/         Its own backend: the admin piece on a project's database (Hono)
projects/demo/                   Example project built with Unobase (a folder; each part is an Nx project)
  ├── unobase/                    Unobase's folder (like Supabase's supabase/), one Nx project:
  │   ├── db/                    the project's SQL: migrations, functions, policies, seeds
  │   ├── compose.yaml           its own services (frontend, Keycloak), on top of the framework's: PostgreSQL,
  │   │                          RustFS (S3), Mailpit (+ the backend with --profile full)
  │   └── .env                   the settings every part shares
  ├── backend/                   The backend app: Hono, Express, Fastify or NestJS, with @unobase/core and the pieces,
  │                              and its own OpenAPI spec (openapi.yaml: its custom endpoints)
  ├── frontend/                  Angular app
  └── e2e/                       Playwright API, client + browser tests
projects/accounts/               The company's login server (an example of apps built together, docs/limits.md)
projects/shop/                   One of the company's apps, logging in on accounts: products, orders, its admins
projects/helpdesk/               Another app logging in on accounts: tickets, live channels, its agents (backend in Fastify)
projects/partner/                An app of another company, allowed by each user on accounts' consent page (backend in Express)
projects/company-e2e/            Playwright tests of them together
```

## Tests

Tests run in **GitHub Actions** on every push and pull request (`.github/workflows/ci.yml`):

- **TypeScript:** builds and typechecks the client and the tests.
- **Backend:** typecheck, unit tests, and integration tests (startup check, endpoints, S3) against a real PostgreSQL migrated by the Flyway image and a real RustFS.
- **E2E:** the full stack in Docker Compose, then Playwright API, client and browser tests, with local storage and with S3 (2 jobs); external mode with Keycloak.
- **Company apps:** `accounts` and `shop`, each its own stack, then the browser through both: login on the login server, orders and their emails, a product picture, live order status, roles per app given on the login server's page, back-channel logout.
- **New project:** `unobase create`, started in Docker; signup, login, and a migration and function added with `unobase new`.
- **Standalone project:** the npm packages as published, from a local registry: `npx @unobase/cli create` outside the repository, its image built and started, then used.

## Running locally (requires Docker, Node 26+)

```bash
npm ci
cp projects/demo/unobase/.env.example projects/demo/unobase/.env
npx nx run demo-unobase:up           # = unobase up: PostgreSQL + RustFS + Mailpit in Docker, then migrations (Flyway)
npx nx run demo-backend:serve # backend on http://localhost:10101
npx nx run demo-frontend:serve     # frontend on http://localhost:10100
```

After changing SQL files: `npx nx run demo-unobase:migrate`. Every project task is a [`unobase` command](docs/cli.md) (`cd projects/demo && npx unobase help`); the Nx targets just call it.

Or everything in Docker: `npx nx run demo-unobase:up-full`, then open http://localhost:10100.

## Docs

- [Architecture](docs/architecture.md) — vision, goals, workspace and project structure
- [Limits](docs/limits.md) — what building example apps together (accounts, shop) showed Unobase lacks, and what would fix it
- [The unobase command](docs/cli.md) — create a project (`npx @unobase/cli create my-app`), run it (up, migrate, dev, api-types) and create SQL files with the next number
- [Backend](docs/backend.md) — Node, Hono / Express / Fastify / NestJS, TypeScript run by Node, postgres.js; auto-exposed SQL functions + custom endpoints
- [Migrations](docs/migrations.md) — Flyway before the app starts; the framework's SQL, then the project's; startup check
- [Database structure](docs/database-structure.md) — Flyway folders, Postgres schemas, naming rules
- [Authentication](docs/authentication.md) — email + password, passing the user to PostgreSQL (RLS)
- [Authentication on Better Auth](docs/better-auth.md) — the backend's auth on Better Auth, in steps (all 7 built)
- [Social login](docs/social-login.md) — Google, Facebook, Apple, Microsoft, GitHub, any OpenID Connect provider (built)
- [Passwordless login](docs/passwordless.md) — a code by email, passkeys (built)
- [Two-factor authentication](docs/two-factor.md) — authenticator app codes, recovery codes, required for some roles (built)
- [External authentication](docs/external-auth.md) — one Keycloak account for several apps (`UB_AUTH_MODE=external`) (built)
- [Login server](docs/login-server.md) — a Unobase app as the company's login server, instead of Keycloak (`UB_AUTH_LOGIN_SERVER=true`) (built)
- [Storage](docs/storage.md) — private and public files (e.g. a profile picture, read straight from the storage), size and type limits, local disk or S3-compatible
- [Admin](docs/admin.md) — `npx unobase admin` (optional): users and roles, jobs, emails, files of a project
- [OpenAPI](docs/openapi.md) — the API spec: fixed endpoints written by hand, SQL functions generated from PostgreSQL; Swagger UI at http://localhost:10101/docs in dev mode, and TypeScript types generated from the database (`nx run demo-frontend:api-types`)
- [Realtime](docs/realtime.md) — events from SQL over SSE (stored, resumable) and live channels over WebSocket (broadcast, presence) (built)
- [Background jobs](docs/jobs.md) — enqueued from SQL with the change, handlers in SQL or code, retries, cron schedules, run by every instance; PostgreSQL only (built)
- [TypeScript client](docs/client.md) — `@unobase/client`: auth, typed SQL functions, storage
- [Development & testing](docs/development-and-testing.md) — real components, Docker, test data
- [Configuration](docs/configuration.md) — ports and environment variables
- [Deployment](docs/deployment.md) — guides, not tooling: the frontend's `config.json` and the API on the same origin or its own (CORS); guides for [hosted PostgreSQL](docs/guides/hosted-postgres.md), [the backend on Oracle Cloud](docs/guides/backend-oracle-cloud.md), [the frontend on Cloudflare](docs/guides/frontend-cloudflare.md), [files on R2](docs/guides/storage-r2.md) and [the mail server](docs/guides/email-provider.md)
- [Email](docs/email.md) — from SQL or code, as background jobs, over SMTP; Mailpit catches them locally (built)
