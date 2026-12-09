# Guide: PostgreSQL on a hosted database

> A guide, not a framework feature: Unobase doesn't deploy ([deployment.md](README.md#guides)). The examples use [Neon](https://neon.com); the steps are the same with any hosted PostgreSQL.

See also: [migrations.md](../database/migrations.md) · [backend-oracle-cloud.md](backend-oracle-cloud.md) · [frontend-cloudflare.md](frontend-cloudflare.md)

## What the database must offer

| Need | Why |
|---|---|
| **PostgreSQL 19** | The version Unobase is tested on (the framework's `compose.yaml`). An older version may work, but nothing checks it |
| **An owner account allowed to create roles** (`CREATEROLE`) | The migrate step creates the roles `anon` and `authenticated` and the backend's own account (`beforeMigrate.sql`). On Neon, the role the project was created with can |
| **A direct connection**, not a pooler in transaction mode | The backend keeps one `LISTEN` connection open for realtime events and jobs ([realtime.md](../features/realtime.md), [jobs.md](../features/jobs.md)). On Neon: the host **without** `-pooler` |
| **A database that stays on** | The backend checks for jobs and events every second, so the database never sits idle: a plan that suspends after a few idle minutes stays awake all month. Check that its compute hours cover that |
| **TLS** | Every hosted database requires it; the backend and Flyway check the server's certificate (below) |

**Not Supabase's database:** it already has roles named `anon` and `authenticated`, with its own grants, which the migrate step would reuse.

## 1. Create the database

1. Create the project, in the region nearest the backend (the Oracle Cloud region, [backend-oracle-cloud.md](backend-oracle-cloud.md)).
2. Note its **host**, **database name**, and the **owner role and password**: the owner is the migration account (`db.migration-user` / `db.migration-password`).
3. Choose the **backend's account**: a name (`db.app-user`, such as `myapp_app`) and a password (`db.app-password`, `openssl rand -base64 32`; never a single quote `'`). **Don't create it**: the migrate step does, and keeps its password in step with the setting.

The owner account never goes to the backend: it owns the tables, and owners bypass row-level security ([migrations.md](../database/migrations.md#accounts-and-credentials)).

## 2. Migrate from GitHub Actions

The production database is migrated by a GitHub Actions job, **before** the new backend is deployed ([migrations.md](../database/migrations.md#production-migrate-in-ci-then-deploy)): the same Flyway image and settings as the `migrate` services of the framework's `compose.yaml`.

In the repository's settings, create an environment named `production` with these secrets:

| Secret | Value |
|---|---|
| `DB_HOST` | The database's host (direct, not pooled) |
| `DB_NAME` | The database's name |
| `DB_MIGRATION_USER`, `DB_MIGRATION_PASSWORD` | The owner account |
| `DB_APP_USER`, `DB_APP_PASSWORD` | The backend's account, as chosen above |

`.github/workflows/deploy.yml`, its first job (the next ones deploy the [backend](backend-oracle-cloud.md#4-build-and-deploy-from-github-actions) and the [frontend](frontend-cloudflare.md#3-deploy-from-github-actions)):

```yaml
name: Deploy
on:
  push:
    branches: [main]
concurrency: deploy-production   # one deploy at a time

jobs:
  migrate:
    runs-on: ubuntu-latest
    environment: production
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with:
          node-version: 26
      - run: npm ci   # the framework's SQL comes with @unobase/core
      - name: Migrate the framework's SQL, then the project's unobase/db/
        env:
          DB_HOST: ${{ secrets.DB_HOST }}
          DB_NAME: ${{ secrets.DB_NAME }}
          FLYWAY_USER: ${{ secrets.DB_MIGRATION_USER }}
          FLYWAY_PASSWORD: ${{ secrets.DB_MIGRATION_PASSWORD }}
          FLYWAY_PLACEHOLDERS_APP_USER: ${{ secrets.DB_APP_USER }}
          FLYWAY_PLACEHOLDERS_APP_PASSWORD: ${{ secrets.DB_APP_PASSWORD }}
        run: |
          flyway() {
            docker run --rm \
              -v "$PWD/node_modules/@unobase/core/sql:/framework:ro" -v "$PWD/db:/db:ro" \
              -e FLYWAY_URL="jdbc:postgresql://$DB_HOST:5432/$DB_NAME?sslmode=verify-full&sslfactory=org.postgresql.ssl.DefaultJavaSSLFactory" \
              -e FLYWAY_USER -e FLYWAY_PASSWORD -e FLYWAY_CREATE_SCHEMAS=true \
              -e FLYWAY_PLACEHOLDERS_APP_USER -e FLYWAY_PLACEHOLDERS_APP_PASSWORD \
              -e REDGATE_DISABLE_TELEMETRY=true \
              "$@" flyway/flyway:13.13.0-alpine migrate
          }
          flyway -e FLYWAY_LOCATIONS=filesystem:/framework/callbacks,filesystem:/framework/migrations,filesystem:/framework/functions \
                 -e FLYWAY_DEFAULT_SCHEMA=ub_flyway -e FLYWAY_SCHEMAS=ub_flyway -e FLYWAY_TABLE=schema_history
          flyway -e FLYWAY_LOCATIONS=filesystem:/framework/callbacks,filesystem:/db/migrations,filesystem:/db/functions,filesystem:/db/policies \
                 -e FLYWAY_DEFAULT_SCHEMA=protected -e FLYWAY_SCHEMAS=protected
```

- **The paths** are a project in its own repository (`unobase init` in it). For a project inside a monorepo like this one, the framework's SQL is `framework/packages/core/sql` and the project's is `projects/<name>/db`.
- **`sslmode=verify-full`** with Java's own certificate list (`DefaultJavaSSLFactory`): the connection is encrypted and the server's certificate is checked.
- **No seeds in production** ([database-structure.md](../database/database-structure.md#seeds--development-and-test-data-repeatable-never-in-production)): the data production needs is in the migrations. For a staging database, in its own GitHub environment, add `filesystem:/db/seeds/shared,filesystem:/db/seeds/staging` to the second run's locations.
- **A failed migration stops the workflow**: the next jobs don't run, and the running backend keeps the database it knows. Migrations must stay compatible with that running version: add before you remove ([migrations.md](../database/migrations.md#production-migrate-in-ci-then-deploy)).
- **The database must accept GitHub's runners**: hosted databases accept connections from anywhere by default. With an IP allow list, the runners' addresses change: allow them all, or migrate from the VM instead.

## 3. The backend's settings

The backend connects with its own account ([backend-oracle-cloud.md](backend-oracle-cloud.md#3-the-files-on-the-vm)), in `unobase/unobase.yaml`:

```yaml
# unobase/unobase.yaml
db:
  host: ep-example-123456.eu-central-1.aws.neon.tech   # direct, not pooled
  port: 5432
  name: myapp
  app-user: myapp_app
  app-password: ${MYAPP_DB_APP_PASSWORD}
  ssl: verify-full
```

- **`db.ssl`**: `verify-full` encrypts and checks the server's certificate against Node's list of authorities; `require` encrypts without checking. `disable`: no TLS (this machine's database), which a hosted database refuses.
- **Migrate first:** the backend doesn't migrate, nor check that the database is up to date: keep the migrate job before the deploy, so the backend never runs against old tables ([migrations.md](../database/migrations.md#production-migrate-in-ci-then-deploy)).

## Backups

- **The provider's**: hosted databases keep a history to restore from (point-in-time restore). Check how far back the plan goes.
- **Your own copy, if you want one**: a scheduled workflow running `pg_dump` with the owner account, the dump stored elsewhere (an R2 or S3 bucket).
- **Files are not in the database**: back up the storage too, unless it is a bucket that keeps its own copies ([storage.md](../features/storage.md)).
