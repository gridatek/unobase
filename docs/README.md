# Unobase: the repository and its docs

For using Unobase, start with the [README](../README.md). This page is the repository's: what is in it, how it is tested, how to run its examples, and every doc. Paths and commands are from the repository's root.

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
  │   ├── keycloak/              the demo's Keycloak realm (unobase compose --profile keycloak)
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

Tests run in **GitHub Actions** on every push and pull request ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)):

- **TypeScript:** builds and typechecks the client and the tests.
- **Backend:** typecheck, unit tests, and integration tests (startup check, endpoints, S3) against a real PostgreSQL migrated by the Flyway image and a real RustFS.
- **E2E:** the services in Docker, the backend and the built frontend on the runner, then Playwright API, client and browser tests, with local storage and with S3 (2 jobs); external mode with Keycloak.
- **Company apps:** `accounts` and `shop`, each its own stack, then the browser through both: login on the login server, orders and their emails, a product picture, live order status, roles per app given on the login server's page, back-channel logout.
- **New project:** `unobase init`, its services in Docker and a builder's backend on the runner; signup, login, and a migration and function added with `unobase new`.
- **Standalone project:** the npm packages as published, from a local registry: a builder's repository outside this one, `unobase init` and a backend on the packages, started, then used.

## Running locally (requires Docker, Node 26+)

```bash
npm ci
npx nx run demo-unobase:up           # = unobase up: PostgreSQL + RustFS + Mailpit in Docker, then migrations (Flyway)
npx nx run demo-backend:serve # backend on http://localhost:10101
npx nx run demo-frontend:serve     # frontend on http://localhost:10100
```

After changing SQL files: `npx nx run demo-unobase:migrate`. Every project task is a [`unobase` command](cli.md) (`cd projects/demo && npx unobase help`); the Nx targets just call it.

## Docs

- [Architecture](architecture.md) — vision, goals, workspace and project structure
- [Limits](limits.md) — what building example apps together (accounts, shop) showed Unobase lacks, and what would fix it
- [The unobase command](cli.md) — a project's `unobase/` folder (`npx unobase init`, in your repository), its services (up, migrate, admin, api-types), SQL files with the next number, the Nx plugin (`@unobase/nx`) and Turborepo's tasks
- [Backend](backend.md) — yours, in your stack: the packages in Hono / Express / Fastify / NestJS, TypeScript run by Node, postgres.js; auto-exposed SQL functions + custom endpoints
- [Migrations](migrations.md) — Flyway before the app starts; the framework's SQL, then the project's; startup check
- [Database structure](database-structure.md) — Flyway folders, Postgres schemas, naming rules
- [Authentication](authentication.md) — email + password, passing the user to PostgreSQL (RLS)
- [Authentication on Better Auth](better-auth.md) — the backend's auth on Better Auth, in steps (all 7 built)
- [Social login](social-login.md) — Google, Facebook, Apple, Microsoft, GitHub, any OpenID Connect provider (built)
- [Passwordless login](passwordless.md) — a code by email, passkeys (built)
- [Two-factor authentication](two-factor.md) — authenticator app codes, recovery codes, required for some roles (built)
- [External authentication](external-auth.md) — one Keycloak account for several apps (`auth.mode: external`) (built)
- [Login server](login-server.md) — a Unobase app as the company's login server, instead of Keycloak (`auth.login-server: true`) (built)
- [Storage](storage.md) — private and public files (e.g. a profile picture, read straight from the storage), size and type limits, local disk or S3-compatible
- [Admin](admin.md) — `npx unobase admin` (optional): users and roles, jobs, emails, files of a project
- [OpenAPI](openapi.md) — the API spec: fixed endpoints written by hand, SQL functions generated from PostgreSQL; Swagger UI at http://localhost:10101/docs in dev mode, and TypeScript types generated from the database (`nx run demo-frontend:api-types`)
- [Realtime](realtime.md) — events from SQL over SSE (stored, resumable) and live channels over WebSocket (broadcast, presence) (built)
- [Background jobs](jobs.md) — enqueued from SQL with the change, handlers in SQL or code, retries, cron schedules, run by every instance; PostgreSQL only (built)
- [TypeScript client](client.md) — `@unobase/client`: auth, typed SQL functions, storage
- [Development & testing](development-and-testing.md) — real components, Docker, test data
- [Configuration](configuration.md) — ports and environment variables
- [Deployment](deployment.md) — guides, not tooling: the frontend's `config.json` and the API on the same origin or its own (CORS); guides for [hosted PostgreSQL](guides/hosted-postgres.md), [the backend on Oracle Cloud](guides/backend-oracle-cloud.md), [the frontend on Cloudflare](guides/frontend-cloudflare.md), [files on R2](guides/storage-r2.md) and [the mail server](guides/email-provider.md)
- [Email](email.md) — from SQL or code, as background jobs, over SMTP; Mailpit catches them locally (built)
