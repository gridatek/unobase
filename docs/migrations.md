# Migrations

> Status: built for local development, CI and tests (Java backend, `demo` project). The production step (Flyway in GitHub Actions before a deploy) comes with [deployment](architecture.md#later-not-in-the-poc). The rule applies to **every** backend (Java, Node and any later one).

See also: [database-structure.md](database-structure.md) (what the `db/` files contain) · [backend-node.md](backend-node.md) · [configuration.md](configuration.md)

## The rule

> **Flyway runs before the app starts, never inside it. The app only checks that the database is up to date.**

| Step | Who does it |
|---|---|
| Apply migrations (`db/` folder) | **Flyway**, as its own step: a `migrate` service in Docker Compose, or a GitHub Actions step |
| Create roles, grant rights, check for tables in `public` | **Flyway SQL callbacks** in `db/callbacks/`, run by that same step |
| Start the app | Only after migrating succeeded |
| At startup | The app **checks** the database is up to date, and refuses to start otherwise |

Every backend works this way, so there's one migration path. A database migrated for the Java backend works as-is with the Node backend, and the other way round.

## Why

- **One path for all backends.** The same Flyway image, configuration and callbacks run everywhere, so backends can't behave differently.
- **The app never holds the owner password.** The owner account (which can change the schema) is used only by the migrate step. The running app only gets the limited app login. See [Accounts and credentials](#accounts-and-credentials).
- **No Java on the production server.** Flyway is written in Java, but it runs on GitHub's machine before the deploy, never on the server you pay for. The server only runs the app, which is what makes the [Node backend](backend-node.md) cheap to host.
- **Faster startup.** Several instances starting at once can never race to migrate.

## Where Flyway runs

| Environment | Who runs Flyway | Image |
|---|---|---|
| **Local development** | The `migrate` service in Docker Compose, before the backend starts | `flyway/flyway:13.13.0-alpine` |
| **CI tests** | The same `migrate` service (E2E), or a Flyway container in Testcontainers (backend integration tests) | `flyway/flyway` |
| **Production** | A GitHub Actions step, **before** the deploy | `flyway/flyway` |

The same image, `db/` folder and configuration are used everywhere, so what runs in production has already run locally and in CI. Java exists only inside the Flyway image: not on the developer's machine, not in the app image, not on the production server.

### Local and CI: the `migrate` service

- `compose.yaml` has a `migrate` service: the `flyway/flyway` image, the project's `db/` folder mounted read-only, and the Flyway configuration from environment variables (`FLYWAY_URL`, `FLYWAY_USER`, `FLYWAY_LOCATIONS`, …) built from the project's `.env`.
- It runs `migrate` and exits. The backend starts only after it succeeds (`depends_on: condition: service_completed_successfully`).
- `nx run <project>:up` (dev mode) starts PostgreSQL and RustFS, then runs `migrate`. To migrate again, for example after editing a SQL function, run **`nx run <project>:migrate`**. You don't need to restart the backend for SQL changes: in dev mode it sees the new entry in the history table within a second and reloads the list of exposed functions, so new functions and changed arguments are picked up too. With dev mode off, the list is read once at startup (see [configuration.md](configuration.md#dev-mode-and-environment)).
- In full Docker mode (`--profile full`), the backend waits for `migrate` to finish successfully.

### Production: migrate in CI, then deploy

```text
push to main → build + tests → flyway migrate (production DB) → deploy the app
```

- **A failed migration stops the deploy**, so the previous version keeps running.
- The previous version is still running while the migration applies, so **migrations must stay compatible with it**. Add before you remove: add a new column first, and drop the old one in a later release. The same goes for exposed functions: the running version keeps its list of functions (with dev mode off it is read once), so add a new function or new optional arguments rather than renaming a function or its arguments.
- CI must reach the production database: directly for a managed Postgres, or through an SSH tunnel for a database on a VPS. That's decided with [deployment](architecture.md#later-not-in-the-poc).

## Flyway configuration

The same settings in every environment:

| Setting | Value |
|---|---|
| Locations | `db/callbacks`, `db/migrations`, `db/functions`, `db/policies`, `db/seeds/shared`, `db/seeds/<env>` (`<env>` from `UB_ENV`) |
| Default schema | `private` (created if missing) |
| History table | `private.flyway_schema_history` |
| Placeholders | Only `app_user` and `app_password` (env `FLYWAY_PLACEHOLDERS_APP_USER` / `FLYWAY_PLACEHOLDERS_APP_PASSWORD`), used **only** in the callbacks. Project SQL files must not contain `${…}`. |
| Account | The migration account, owner of the tables (`UB_DB_MIGRATION_USER` / `UB_DB_MIGRATION_PASSWORD`) |

## Bootstrap: shared SQL callbacks

Flyway runs these files automatically around every `migrate`, even when nothing is pending, so grants are always up to date:

| Callback | Does |
|---|---|
| `db/callbacks/beforeMigrate.sql` | Creates the `anon` and `authenticated` roles (NOLOGIN), creates or updates the app login role (`${app_user}` / `${app_password}`), and grants it `anon` and `authenticated`. Fails if the app account is the owner account (owners bypass RLS). |
| `db/callbacks/afterMigrate.sql` | Grants USAGE on schemas and rights on tables (except `auth`, `storage` and `realtime`, which only the app login reaches). Gives the app login read-only access (`SELECT`) to the history table for the startup check, with no access for `anon` and `authenticated`. **Fails if a table exists in `public`**: a `DO` block raises an error naming the tables, so the migration fails and the app never starts. |

Like the auth starter migrations, these are framework files copied into each project's `db/` folder when the project is created. They replaced the Java-only bootstrap code. Example: `projects/demo/db/callbacks/`.

## Startup check

Every backend checks at startup, using the app login (read-only), and **refuses to start** if the database isn't up to date. The error names the scripts.

| Found | Means |
|---|---|
| A `V__` script whose version isn't in the history | Pending migration |
| An `R__` script whose checksum differs from the last applied one | Pending change (for example an edited function) |
| An entry with `success = false` | Failed migration |
| A `V__` script that changed after it was applied | Edited migration: not allowed |

- **Java:** uses Flyway's library **only** for this check (`validate`, read-only, `dev.unobase.starter.db.MigrationCheck`). It never calls `migrate`. It also refuses to start if a table exists in `public`, in case the migrate step's failure was ignored.
- **Node:** compares its `db/` files with the history table, using Flyway's checksum (CRC32), computed read-only, with the same rules as Flyway's `validate` (`verifyDatabase`, see [backend-node.md](backend-node.md#startup-check-rules)). It also refuses to start if a table exists in `public`.
- The check catches a deploy that skipped the migrate step, or a developer who forgot `nx run <project>:migrate`.

## Accounts and credentials

| Account | Used by | Credentials live in |
|---|---|---|
| **Migration** (`UB_DB_MIGRATION_USER`) | The migrate step only: `migrate` service, CI step | `.env` locally, a GitHub secret in CI. **Never given to the app.** |
| **App login** (`UB_DB_APP_USER`) | The running app (connection pool and startup check) | `.env` locally, the server's environment in production |

The app login's password is set by `beforeMigrate.sql` from the `app_password` placeholder, so the migrate step also needs `UB_DB_APP_PASSWORD`. The password must not contain a single quote (`'`).

## Tests

- **E2E (Docker Compose):** the `migrate` service runs before the backends, as in development.
- **Backend integration tests (Testcontainers):** start PostgreSQL, then a `flyway/flyway` container with the project's `db/` folder, then the app. The same image and settings as Compose, so the tests migrate the way production does.
- **Startup check tests:** an app started on a database with a pending script must refuse to start, and say which script.
