# Migrations

> Status: built for local development, CI and tests, in both backends (`demo` project). The production step (Flyway in GitHub Actions before a deploy) comes with [deployment](architecture.md#later). The rule applies to **every** backend (Java, Node and any later one).

See also: [database-structure.md](database-structure.md) (what the `db/` files contain) · [backend-node.md](backend-node.md) · [configuration.md](configuration.md)

## The rule

> **Flyway runs before the app starts, never inside it. The app only checks that the database is up to date.**

| Step | Who does it |
|---|---|
| Apply migrations: the [framework's SQL](#the-frameworks-sql), then the project's `db/` folder | **Flyway**, as its own step: two services in Docker Compose (`migrate-framework`, then `migrate`), or a GitHub Actions step |
| Create roles, grant rights, check for tables in `public` | **Flyway SQL callbacks**, the framework's (`framework/sql/callbacks/`), run by that same step |
| Start the app | Only after migrating succeeded |
| At startup | The app **checks** the database is up to date, and refuses to start otherwise |

Every backend works this way, so there's one migration path. A database migrated for the Java backend works as-is with the Node backend, and the other way round.

## Why

- **One path for all backends.** The same Flyway image, configuration and callbacks run everywhere, so backends can't behave differently.
- **The app never holds the owner password.** The owner account (which can change the schema) is used only by the migrate step. The running app only gets the limited app login. See [Accounts and credentials](#accounts-and-credentials).
- **No Java on the production server.** Flyway is written in Java, but it runs on GitHub's machine before the deploy, never on the server you pay for. The server only runs the app, which is what makes the [Node backend](backend-node.md) cheap to host.
- **Faster startup.** Several instances starting at once can never race to migrate.

## The framework's SQL

The framework's tables and functions (auth, storage, realtime, jobs, email) and the callbacks are not in the project: they live in the framework, `framework/sql/`, and come with it (in the npm package `@unobase/server` as `sql/`, in the Java starter's jar as `unobase/sql`). A project's `db/` holds only its own SQL.

```text
framework/sql/
├── callbacks/   beforeMigrate.sql, afterMigrate.sql (roles, grants, the public check)
├── migrations/  V1__create_auth.sql … V8__create_user_roles.sql
└── functions/   R__1_010_auth_user_id.sql … R__1_025_auth_emails.sql
```

- **Two Flyway runs, two history tables.** The framework's SQL first, with its own history table `ub_flyway.schema_history`; then the project's `db/`, with `private.flyway_schema_history`. Their version numbers never collide: a project's migrations start at `V1`.
- **Updating the framework updates its SQL.** A new release brings its new migrations; the next migrate step applies them, before the project's.
- **Released framework migrations are never edited**, only added to: a database migrated with an earlier release would refuse to start. CI checks it against the last release tag (`tools/check-framework-migrations.ts`).
- **The project changes the framework through hooks**, SQL functions in `private` that the framework calls when they exist: `private.realtime_authorize(channel)` ([realtime.md](realtime.md)), `private.auth_email(kind, link)` ([authentication.md](authentication.md#email-texts)) and the SQL job handlers `private.job_<kind>(payload)` ([jobs.md](jobs.md)). Its own tables can reference the framework's (`REFERENCES ub_auth.users`).

## Where Flyway runs

| Environment | Who runs Flyway | Image |
|---|---|---|
| **Local development** | The `migrate` service in Docker Compose, before the backend starts | `flyway/flyway:13.13.0-alpine` |
| **CI tests** | The same `migrate` service (E2E), or a Flyway container in Testcontainers (backend integration tests) | `flyway/flyway` |
| **Production** | A GitHub Actions step, **before** the deploy | `flyway/flyway` |

The same image, SQL folders and configuration are used everywhere, so what runs in production has already run locally and in CI. Java exists only inside the Flyway image: not on the developer's machine, not in the app image, not on the production server.

### Local and CI: the migrate services

- `compose.yaml` has two services on the `flyway/flyway` image, sharing their settings (`x-flyway`): `migrate-framework` (the framework's SQL) and `migrate` (the project's `db/`, after `migrate-framework` succeeded). Both mount the framework's SQL as `/framework` and `db/` as `/db`, read-only, with the Flyway configuration from environment variables (`FLYWAY_URL`, `FLYWAY_USER`, `FLYWAY_LOCATIONS`, …) built from the project's `.env`. The framework's SQL is `../../framework/sql` in this repository, `./node_modules/@unobase/server/sql` in a standalone project.
- Each runs `migrate` and exits. The backend starts only after `migrate` succeeds (`depends_on: condition: service_completed_successfully`).
- `unobase up` (dev mode) starts PostgreSQL and RustFS, then runs both. To migrate again, for example after editing a SQL function, run **`unobase migrate`**. You don't need to restart the backend for SQL changes: in dev mode it sees the new entry in the history table within a second and reloads the list of exposed functions, so new functions and changed arguments are picked up too. With dev mode off, the list is read once at startup (see [configuration.md](configuration.md#dev-mode-and-environment)).
- In full Docker mode (`--profile full`), the backend waits for both to finish successfully.

### Production: migrate in CI, then deploy

```text
push to main → build + tests → flyway migrate (production DB) → deploy the app
```

- **A failed migration stops the deploy**, so the previous version keeps running.
- The previous version is still running while the migration applies, so **migrations must stay compatible with it**. Add before you remove: add a new column first, and drop the old one in a later release. The same goes for exposed functions: the running version keeps its list of functions (with dev mode off it is read once), so add a new function or new optional arguments rather than renaming a function or its arguments.
- CI must reach the production database: directly for a managed Postgres, or through an SSH tunnel for a database on a VPS. That's decided with [deployment](architecture.md#later).

## Flyway configuration

The same settings in every environment:

| Setting | Framework run (`migrate-framework`) | Project run (`migrate`) |
|---|---|---|
| Locations | `framework/sql/callbacks`, `framework/sql/migrations`, `framework/sql/functions` | `framework/sql/callbacks`, `db/migrations`, `db/functions`, `db/policies`, `db/seeds/shared`, `db/seeds/<env>` (`<env>` from `UB_ENV`) |
| Default schema | `ub_flyway` (created if missing) | `private` (created if missing) |
| History table | `ub_flyway.schema_history` | `private.flyway_schema_history` |

Both runs: placeholders `app_user` and `app_password` only (env `FLYWAY_PLACEHOLDERS_APP_USER` / `FLYWAY_PLACEHOLDERS_APP_PASSWORD`), used **only** in the callbacks, so SQL files must not contain `${…}`; and the migration account, owner of the tables (`UB_DB_MIGRATION_USER` / `UB_DB_MIGRATION_PASSWORD`).

## Bootstrap: shared SQL callbacks

Flyway runs these files automatically around every `migrate` (both runs), even when nothing is pending, so grants are always up to date:

| Callback | Does |
|---|---|
| `beforeMigrate.sql` | Creates the `anon` and `authenticated` roles (NOLOGIN), creates or updates the app login role (`${app_user}` / `${app_password}`), and grants it `anon` and `authenticated`. Fails if the app account is the owner account (owners bypass RLS). |
| `afterMigrate.sql` | Grants USAGE on schemas and rights on tables (except the framework's `ub_` schemas, which only the app login reaches). Gives the app login read-only access (`SELECT`) to both history tables for the startup check, with no access for `anon` and `authenticated`. **Fails if a table exists in `public`**: a `DO` block raises an error naming the tables, so the migration fails and the app never starts. |

They are framework files (`framework/sql/callbacks/`), not copied into projects.

## Startup check

Every backend checks at startup, using the app login (read-only), and **refuses to start** if the database isn't up to date: the framework's SQL (the one the backend comes with) against `ub_flyway.schema_history`, and the project's `db/` against `private.flyway_schema_history`. The error names the scripts (`framework SQL, …` for the framework's).

| Found | Means |
|---|---|
| A `V__` script whose version isn't in the history | Pending migration |
| An `R__` script whose checksum differs from the last applied one | Pending change (for example an edited function) |
| An entry with `success = false` | Failed migration |
| A `V__` script that changed after it was applied | Edited migration: not allowed |

- **Java:** uses Flyway's library **only** for this check (`validate`, read-only, `dev.unobase.starter.db.MigrationCheck`). It never calls `migrate`. It also refuses to start if a table exists in `public`, in case the migrate step's failure was ignored.
- **Node:** compares the SQL files with the history tables, using Flyway's checksum (CRC32), computed read-only, with the same rules as Flyway's `validate` (`verifyDatabase`, see [backend-node.md](backend-node.md#startup-check-rules)). It also refuses to start if a table exists in `public`.
- The check catches a deploy that skipped the migrate step, or a developer who forgot `unobase migrate`.

## Accounts and credentials

| Account | Used by | Credentials live in |
|---|---|---|
| **Migration** (`UB_DB_MIGRATION_USER`) | The migrate step only: `migrate` service, CI step | `.env` locally, a GitHub secret in CI. **Never given to the app.** |
| **App login** (`UB_DB_APP_USER`) | The running app (connection pool and startup check) | `.env` locally, the server's environment in production |

The app login's password is set by `beforeMigrate.sql` from the `app_password` placeholder, so the migrate step also needs `UB_DB_APP_PASSWORD`. The password must not contain a single quote (`'`).

## Tests

- **E2E (Docker Compose):** the migrate services run before the backends, as in development.
- **Backend integration tests (Testcontainers):** start PostgreSQL, then two `flyway/flyway` runs (the framework's SQL, then the project's `db/` folder), then the app. The same image and settings as Compose, so the tests migrate the way production does.
- **Startup check tests:** an app started on a database with a pending script must refuse to start, and say which script.
