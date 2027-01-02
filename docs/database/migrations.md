# Migrations

> Status: built for local development, CI and tests (`demo` project). In production, a GitHub Actions job runs Flyway before the deploy: the workflow is in the [hosted PostgreSQL guide](../deploy/hosted-postgres.md#2-migrate-from-github-actions).

See also: [database-structure.md](database-structure.md) (what the `unobase/db/` files contain) · [backend.md](../get-started/backend.md) · [configuration.md](../get-started/configuration.md)

## The rule

> **Flyway runs before the app starts, never inside it.**

| Step | Who does it |
|---|---|
| Apply migrations: the [framework's SQL](#the-frameworks-sql), then the project's `unobase/db/` folder | **Flyway**, as its own step: `unobase migrate`, on your machine, in CI and before a deploy ([where Flyway runs](#where-flyway-runs)) |
| Create roles, grant rights, check for tables in `fn` | **Flyway SQL callbacks**, the framework's (`framework/packages/core/sql/callbacks/`), run by that same step |
| Start the app | Only after migrating succeeded: `unobase up` and `unobase migrate` locally, the migrate step before the deploy |

There is one migration path, and it doesn't depend on the backend's code.

## Why

- **One path for all backends.** The same Flyway version, configuration and callbacks run everywhere, so backends can't behave differently.
- **The app never holds the owner password.** The owner account (which can change the schema) is used only by the migrate step. The running app only gets the limited app login. See [Accounts and credentials](#accounts-and-credentials).
- **No Java on the production server.** Flyway is written in Java, but it runs on GitHub's machine before the deploy, never on the server you pay for. The server only runs the app, which is what makes the [backend](../get-started/backend.md) cheap to host.
- **Faster startup.** Several instances starting at once can never race to migrate.

## The framework's SQL

The framework's tables and functions (auth, storage, realtime, jobs, push, email) and the callbacks are not in the project: they live in the framework, `framework/packages/core/sql/`, and come with it (in the npm package `@unobase/core` as `sql/`). A project's `unobase/db/` holds only its own SQL.

```text
framework/packages/core/sql/
├── callbacks/   beforeMigrate.sql, afterMigrate.sql (roles, grants, the fn check)
├── migrations/  one per area: V1__create_auth.sql, V2__create_login_server.sql, V3__create_external_auth.sql,
│                V4__create_storage.sql, V5__create_realtime.sql, V6__create_jobs.sql
└── functions/   R__2_001_table_comments.sql … R__2_025_auth_emails.sql
```

- **Two Flyway runs, two history tables.** The framework's SQL first, with its own history table `ub.flyway_schema_history`; then the project's `unobase/db/`, with `public.flyway_schema_history` (Flyway's default name for both). A database where another app's Flyway has its history in `public` is refused, that app's tables and history untouched: the project's run would take it for its own. Give Unobase its own database, or move that history to another schema. Their version numbers never collide: a project's migrations start at `V1`.
- **Updating the framework updates its SQL.** A new release brings its new migrations; the next migrate step applies them, before the project's.
- **Before 1.0, framework migrations are edited in place:** a change to a table of `ub` goes into the migration that creates the table, not into a new one. The framework has no users yet, so no database has to be upgraded: after updating, recreate it (`unobase db-reset`).
- **From 1.0 on, released framework migrations are never edited**, only added to: a database migrated with an earlier release would refuse to start. CI checks it against the last release tag (`tools/check-framework-migrations.ts`; it checks nothing while the last tag is `v0.*`).
- **Removing one of the framework's functions** is the same as a project's ([removing a function](database-structure.md#removing-a-function)): its file deleted (Flyway ignores a missing repeatable), and the function dropped by a framework migration, `DROP FUNCTION IF EXISTS ub.<name>(<argument types>)`. Before 1.0, the next `unobase db-reset` is enough instead; from 1.0, the migration is required, or every database keeps the function.
- **No comments in migrations**, the framework's or a project's: a migration runs once, and correcting a comment later would change its checksum, which every database that ran it refuses. What a migration does is explained in these docs. Repeatable files (`R__` functions, seeds, the callbacks) keep their comments: they run again when they change, so a comment can be corrected freely.
- **The project changes the framework through hooks**, SQL functions in `ub` that the framework calls when they exist: `ub.auth_email(kind, link, details)` ([authentication.md](../auth/authentication.md#email-texts)), `ub.may_sign_up(email)` ([who may sign up](../auth/authentication.md#who-may-sign-up)) and the SQL job handlers `ub.job_<kind>(payload)` ([jobs.md](../features/jobs.md)). The emails and the jobs can be [written in Node](../get-started/sql-to-node.md#what-becomes-what) instead. Its own tables can reference the framework's (`REFERENCES ub.users`).

## Where Flyway runs

| Environment | Who runs Flyway | Image |
|---|---|---|
| **Local development** | `unobase up`, `unobase migrate`, before the backend starts, as `migrate.runner` says: Flyway's command line (`download`, what `unobase init` writes), or the `migrate` services in Docker Compose (`docker`) | Flyway 13.15.0's command line, or the `flyway/flyway:13.15.0-alpine` image |
| **CI tests** | `unobase up` (E2E: the command line, cached), or a Flyway container in Testcontainers (backend integration tests) | Both |
| **Production** | `UB_ENV=production unobase migrate` in a GitHub Actions job, **before** the deploy | The command line |

The same Flyway, SQL folders and configuration are used everywhere, so what runs in production has already run locally and in CI. Java exists only inside Flyway: its image, or its command line's own runtime ([`migrate.runner: download`](#two-runners-migraterunner)); not in your backend, not on the production server.

### With Docker: the migrate services

With `migrate.runner: docker`, locally:

- The framework's `compose.yaml` ([Docker](../contributing/development-and-testing.md#docker)) has two services on the `flyway/flyway` image, sharing their settings (`x-flyway`): `migrate-framework` (the framework's SQL) and `migrate` (the project's `unobase/db/`, after `migrate-framework` succeeded). Both mount the framework's SQL as `/framework` and `unobase/db/` as `/db`, read-only, with the Flyway configuration from environment variables (`FLYWAY_URL`, `FLYWAY_USER`, `FLYWAY_LOCATIONS`, …) built from the project's local settings (`unobase.yaml` and `unobase-local.yaml`). The `unobase` command gives them where both are: the framework's SQL is `@unobase/core`'s `sql/` (`framework/packages/core/sql` in this repository).
- Each runs `migrate` and exits; `migrate` starts only after `migrate-framework` succeeded (`depends_on: condition: service_completed_successfully`). The backends are not in Compose: start yours after `unobase up`.

With either runner, `unobase up` starts the services, then migrates. To migrate again, for example after editing a SQL function, run **`unobase migrate`**. You don't need to restart the backend for SQL changes: in dev mode it sees the new entry in the history table within a second and reloads the list of exposed functions, so new functions and changed arguments are picked up too. With dev mode off, the list is read once at startup (see [configuration.md](../get-started/configuration.md#dev-mode-and-environment)).

### Two runners: `migrate.runner`

How `unobase migrate` (and `unobase up`) runs Flyway, written in `unobase.yaml`, for every environment or one (its `environments.<name>` block, or this machine's `unobase-local.yaml`). `unobase init` writes `download` in `unobase.yaml`: the same Flyway on this machine, in CI and in production. On a system without Flyway's download (Linux on arm64, a dev container on an Apple Silicon Mac), it also writes `docker` in `unobase-local.yaml`: this machine migrates with the image.

```yaml
migrate:
  runner: download     # or docker
```

| | `docker` | `download` |
|---|---|---|
| **Flyway** | The `flyway/flyway` image, in the migrate services above | Its command line: the open-source release of the image's version, with its own Java runtime |
| **Needs** | Docker | Nothing: `unobase migrate` downloads it the first time (about 360 MB), checks its sha256, and keeps it once for this machine, every project's, in the user's cache folder (Windows: `%LOCALAPPDATA%\unobase\flyway`, macOS: `~/Library/Caches/unobase/flyway`, else `~/.cache/unobase/flyway`) |
| **Database** | The one of the environment `UB_ENV` names: locally the migrate services above; another, the image run with the same settings as the command line's (`docker run`), the SQL folders mounted read-only; on Linux on the machine's network (a `db.host` of `localhost`: PostgreSQL on the same machine, an SSH tunnel), with Docker Desktop (Windows, macOS) on its own, where the machine is `host.docker.internal` | The one of the environment `UB_ENV` names, `local` by default |
| **Where** | Any system with Docker (the image is amd64 and arm64) | Windows (x64, and Arm through its x64 emulation), macOS (Intel, Apple), Linux x64 (glibc or musl/Alpine); not Linux on arm64 (Flyway publishes no archive): `docker` there, production too |

- **The same two runs** either way: the same locations, schemas, history tables and placeholders ([below](#flyway-configuration)), passed to the command line as `FLYWAY_*` environment variables (the password is not on the command line).
- **`download`: the environment's database**, its `db.host`, `db.port`, `db.name` and migration account (`db.migration-user` / `db.migration-password`), as its backend gets them, the files' `${…}` from the variables. Of another environment it reads only the database's settings and `migrate.runner`: the job needs the database's secrets, none of the app's (its auth secret, SMTP…). So a CI job migrates production with the two passwords:

```bash
cd unobase   # the commands run in the Unobase folder
UB_ENV=production SHOP_DB_MIGRATION_PASSWORD="$OWNER_PASSWORD" SHOP_DB_APP_PASSWORD="$APP_PASSWORD" npx unobase migrate
```

- **Ahead of time:** `unobase flyway install` downloads it now (for a CI cache, before working offline), anywhere, and prints its path ([cli.md](../get-started/cli.md)). In GitHub Actions, cache the folder (`~/.cache/unobase/flyway`), as this repository's CI does.
- **One version:** the CLI's Flyway is the image's (a test checks), so both runners apply the same SQL the same way.
- **The PostgreSQL itself is yours** with `download` outside `local`, already running; locally, `unobase up` starts it in Docker either way.

### When a migration is refused

Each run says first which database it migrates: `Migrating staging: shop at db.example.com:5432`. Flyway stops before it changes anything when the project's files don't follow what the database ran, and `unobase migrate` says which file, and what to do:

| Found | What to do |
|---|---|
| A `V__` file edited or renamed after it ran | Put it back as it was, and write the change in a new migration (`unobase new migration <name>`) |
| A `V__` file deleted after it ran | Put it back |
| A new file numbered below one that ran (two branches merged) | Give it the next number |
| The framework's own SQL changed: a new version of Unobase, before 1.0 | On your machine, start over: `unobase db-reset`, then `unobase up` |

- **Flyway's advice to "run repair"** isn't for this: it only makes the history accept the edited file, whose change never reaches the database.
- **On your machine,** starting over with an empty database is always possible (`unobase db-reset`, then `unobase up`): its data is deleted, the seeds run again.
- **A mistake in the SQL** changes nothing: each migration runs in one transaction, and those before it stay. Correct the file, and run it again.

### Production: migrate in CI, then deploy

```text
push to main → build + tests → UB_ENV=production unobase migrate → deploy the app
```

- **A failed migration stops the deploy**, so the previous version keeps running.
- The previous version is still running while the migration applies, so **migrations must stay compatible with it**. Add before you remove: add a new column first, and drop the old one in a later release. The same goes for exposed functions: the running version keeps its list of functions (with dev mode off it is read once), so add a new function or new optional arguments rather than renaming a function or its arguments.
- **It connects before Flyway runs**, and says in a line what is wrong with the address, the account, the database's name or the server's certificate. A server that isn't the PostgreSQL version Unobase is tested on is a warning.
- CI must reach the production database: directly for a hosted PostgreSQL ([the guide](../deploy/hosted-postgres.md#2-migrate-from-github-actions)), or through an SSH tunnel for a database on a VM.

## Flyway configuration

The same settings in every environment:

| Setting | Framework run (`migrate-framework`) | Project run (`migrate`) |
|---|---|---|
| Locations | `framework/packages/core/sql/callbacks`, `framework/packages/core/sql/migrations`, `framework/packages/core/sql/functions` | `framework/packages/core/sql/callbacks`, `unobase/db/migrations`, `unobase/db/functions`, `unobase/db/seeds/shared`, `unobase/db/seeds/<env>` (`<env>` from `UB_ENV`) |
| Default schema | `ub` (created if missing) | `public`: a name without a schema goes there |
| History table | `ub.flyway_schema_history` | `public.flyway_schema_history` |
| Time zone | UTC, whatever the machine's (`FLYWAY_INIT_SQL`): [dates](dates.md) | The same |
| Baseline | | Version 0, if `public` already has something: every migration still runs |
| Ignored | `*:future,repeatable:missing`: a migration applied by a newer release (a rolling deploy), and a repeatable file deleted since it ran ([removing a function](database-structure.md#removing-a-function)) | The same |

Both runs use the migration account, owner of the tables (`db.migration-user` / `db.migration-password`).

**`${…}` in your SQL is text,** kept as you wrote it: an email's text, a JavaScript template. Flyway fills in only `${ub:app_user}` and `${ub:app_password}`, for the callbacks below (`FLYWAY_PLACEHOLDER_PREFIX`).

**Not supported yet:** marking migrations as already applied (Flyway's `baseline`, for a database that had its tables before Flyway). `unobase migrate` only runs `flyway migrate`.

## Bootstrap: shared SQL callbacks

Flyway runs these files automatically around every `migrate` (both runs), even when nothing is pending, so grants are always up to date:

| Callback | Does |
|---|---|
| `beforeMigrate.sql` | Creates the role requests run as, `ub_caller` (NOLOGIN), and the one your AI assistant reads with, `ub_reader` (NOLOGIN), creates or updates the app login role (`${ub:app_user}` / `${ub:app_password}`), and grants it `ub_caller`. Fails if the app account is the owner account (owners bypass RLS), or if another app's Flyway history is in `public`. |
| `afterMigrate.sql` | Grants USAGE on schemas and rights on tables (except the framework's `ub`, which only the app login reaches; `ub_reader` reads those without a secret): those the migration account owns, not another app's. On `ub`'s tables, removes any right the database's default privileges gave `ub_caller` or everyone (`PUBLIC`). Gives the app login read-only access (`SELECT`) to both history tables (dev mode reloads the exposed functions when they change, and the startup check reads them), with no access for `ub_caller`. **Fails if a table exists in `fn`**: a `DO` block raises an error naming the tables, so the migration fails. |

They are framework files (`framework/packages/core/sql/callbacks/`), not copied into projects.

## Startup check

**Only when the code gives the backend the project's `db/` folder** (`createUnobase({ settings: { 'db.location': … } })`, as the framework's own tests do). A backend that reads its `config.yaml` doesn't check: `unobase migrate`, and the migrate step before each deploy, keep the database current.

Then the backend checks at startup, using the app login (read-only), and **refuses to start** if the database isn't up to date: the framework's SQL (the one the backend comes with) against `ub.flyway_schema_history`, and the project's `unobase/db/` against `public.flyway_schema_history`. The error names the scripts (`framework SQL, …` for the framework's).

| Found | Means |
|---|---|
| A `V__` script whose version isn't in the history | Pending migration; numbered below one that ran, it needs the next number |
| An `R__` script whose checksum differs from the last applied one | Pending change (for example an edited function) |
| An entry with `success = false` | Failed migration |
| A `V__` script that changed after it was applied | Edited migration: not allowed |

- **How:** it compares the SQL files with the history tables, using Flyway's checksum (CRC32), computed read-only, with the same rules as Flyway's `validate` (`verifyDatabase`, see [backend.md](../get-started/backend.md#startup-check-rules)). It also refuses to start if a table exists in `fn`, in case the migrate step's failure was ignored.

## Accounts and credentials

| Account | Used by | Credentials live in |
|---|---|---|
| **Migration** (`db.migration-user`) | `unobase migrate` only, on your machine and in CI | `unobase-local.yaml` locally (made-up), a GitHub secret in CI. **Never given to the app.** |
| **App login** (`db.app-user`) | The running app (its connection pool) | `unobase-local.yaml` locally (made-up), the server's environment in production (`${…}`) |

The app login's password is set by `beforeMigrate.sql` from `${ub:app_password}`, so the migrate step also needs `db.app-password`. The password must not contain a single quote (`'`).

## Tests

- **E2E:** `unobase up` migrates before the backends start, as in development, with Flyway's command line; CI's new project migrates with the image too.
- **Backend integration tests (Testcontainers):** start PostgreSQL, then two `flyway/flyway` runs (the framework's SQL, then the project's `unobase/db/` folder), then the app. The same Flyway version and settings, so the tests migrate the way production does.
- **The commands** (`framework/packages/cli/test/commands.it.ts`): `up`, `migrate` and `db-reset` on a builder's projects, with Docker: another project's name or ports, a migration edited, deleted or numbered too low, a table without row-level security, a view that reads past it, a changed password, no database, no Docker.
- **Startup check tests:** an app started on a database with a pending script must refuse to start, and say which script.
