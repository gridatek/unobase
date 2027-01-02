# Unobase docs

Unobase is the PostgreSQL-first backend framework for Node.js. Follow the [quick start](../README.md) to write a SQL function and call it from TypeScript.

## Get started

- [Your first table](get-started/first-table.md) — after the quick start: a table of each user's rows, its SQL functions, a login and typed pages, the first admin
- [Frontend and backend apart](get-started/frontend-and-backend-apart.md) — two folders and two servers: for a phone app, a game, a frontend you already have, or one on a static host
- [CLI](get-started/cli.md) — a project's `unobase/` folder (`npx unobase init` in it, made first), the commands run in it, its services (up, migrate, types), SQL files with the next number, your AI assistant (`unobase mcp`), the Nx plugin (`@unobase/nx`) and Turborepo's tasks
- [Configuration](get-started/configuration.md) — [local development, staging and production](get-started/configuration.md#environments) in one project, secrets and ports
- [Backend](get-started/backend.md) — yours, in your stack: the packages in Hono / Express / Fastify / NestJS, TypeScript run by Node, postgres.js; auto-exposed SQL functions + custom endpoints
- [Rewrite a SQL function in Node](get-started/sql-to-node.md) — step by step, with an example: the route, its call in the frontend, dropping the SQL function, and what each SQL feature becomes in code
- [TypeScript client](get-started/client.md) — `@unobase/client`: auth, typed SQL functions, storage
- [Unobase and Supabase](get-started/supabase.md) — what is the same, what differs (who runs the backend, how users' rows are protected, what it costs), and when to choose which

## Database

- [Database structure](database/database-structure.md) — Flyway folders, Postgres schemas, naming rules
- [Migrations](database/migrations.md) — Flyway before the app starts; the framework's SQL, then the project's
- [Types](database/types.md) — one set of TypeScript types for the frontend and the backend, generated from the database by Supabase's generator (`unobase types`): what may be null, and what a date or a number is
- [Dates and time zones](database/dates.md) — everything in UTC, and the app converts: what to write in the database, in the server and in the app
- [Audit log](database/audit-log.md) — who changed which row, when, and what it was before: one line of SQL for each table
- [OpenAPI](database/openapi.md) — the API spec: fixed endpoints written by hand, SQL functions generated from PostgreSQL; Swagger UI in dev mode

## Authentication

- [Authentication](auth/authentication.md) — email + password, roles, passing the user to PostgreSQL (RLS)
- [Passwordless login](auth/passwordless.md) — a code by email, passkeys
- [Two-factor authentication](auth/two-factor.md) — authenticator app codes, recovery codes, required for some roles
- [The user's account](auth/account.md) — name and picture, change password, change email, sessions, delete account
- [Social login](auth/social-login.md) — Google, Facebook, Apple, Microsoft, GitHub, 30 others, any OpenID Connect provider
- [Bring the users you already have](auth/existing-users.md) — copied in SQL with their passwords, from your app or from Supabase
- [Better Auth's plugins](auth/plugins.md) — organizations, usernames, guests, API keys… in your backend
- [External authentication](auth/external-auth.md) — one Keycloak account for several apps (`auth.mode: external`)
- [Login server](auth/login-server.md) — a Unobase app as the company's login server, instead of Keycloak (`auth.login-server: true`)
- [Authentication on Better Auth](auth/better-auth.md) — how the backend's auth is built on Better Auth

## Features

- [Storage](features/storage.md) — private and public files (e.g. a profile picture, read straight from the storage), size and type limits, local disk or S3-compatible
- [Realtime](features/realtime.md) — channels: what the backend and the apps send, who is there, over one connection
- [Background jobs](features/jobs.md) — enqueued from SQL with the change, handlers in SQL or code, retries, cron schedules, run by every instance; PostgreSQL only
- [Push notifications](features/push.md) — to the users' browsers and phones, from SQL or code, as background jobs
- [Email](features/email.md) — from SQL or code, as background jobs, over SMTP; Mailpit catches them locally
- [Translations](features/translations.md) — the user's locale, the emails in it, and content in several languages, such as a blog
- [Admin](features/admin.md) — the routes for admin pages of your own: users and roles, jobs, emails, files of a project

## Deploy

- [Deployment](deploy/README.md) — guides, not tooling: the frontend's `config.json` and the API on the same origin or its own (CORS)
- Guides: [hosted PostgreSQL](deploy/hosted-postgres.md), [backups and recovery](deploy/backups.md), [a copy of production on your machine](deploy/copy-production.md), [the backend on Oracle Cloud](deploy/backend-oracle-cloud.md), [the frontend on Cloudflare](deploy/frontend-cloudflare.md), [files on R2](deploy/storage-r2.md), [the mail server](deploy/email-provider.md), [seeing what it does, with OpenTelemetry](deploy/opentelemetry.md)

## Contributing

For working on Unobase itself:

- [The repository](contributing/repository.md) — what is where, how it is tested, how to run the example apps
- [Architecture](contributing/architecture.md) — vision, goals, workspace and project structure
- [Development & testing](contributing/development-and-testing.md) — real components, Docker, test data
- [Limits](contributing/limits.md) — what building example apps together showed Unobase lacks (accounts, shop, helpdesk, partner), and what would fix it
