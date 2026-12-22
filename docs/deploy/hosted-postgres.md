# Guide: PostgreSQL on a hosted database

> A guide, not a framework feature: Unobase doesn't deploy ([deployment.md](README.md#guides)). The examples use [Neon](https://neon.com); the steps are the same with any hosted PostgreSQL.

See also: [migrations.md](../database/migrations.md) · [backend-oracle-cloud.md](backend-oracle-cloud.md) · [frontend-cloudflare.md](frontend-cloudflare.md)

## What the database must offer

| Need | Why |
|---|---|
| **PostgreSQL 19** | The version Unobase is tested on (the framework's `compose.yaml`). An older version may work, but nothing checks it |
| **An owner account allowed to create roles** (`CREATEROLE`) | The migrate step creates the role requests run as (`ub_request`) and the backend's own account (`beforeMigrate.sql`). On Neon, the role the project was created with can |
| **A direct connection**, not a pooler in transaction mode | The backend keeps one `LISTEN` connection open for realtime events and jobs ([realtime.md](../features/realtime.md), [jobs.md](../features/jobs.md)). On Neon: the host **without** `-pooler` |
| **A database that stays on** | The backend checks for jobs and events every second, so the database never sits idle: a plan that suspends after a few idle minutes stays awake all month. Check that its compute hours cover that |
| **TLS** | Every hosted database requires it; the backend and the migration check the server's certificate (`db.ssl: verify-full`, below) |

**Not Supabase's database:** its own API (the Data API) can serve the tables of `public` directly, past your functions and their checks, to anyone with the project's public key.

## 1. Create the database

1. Create the project, in the region nearest the backend (the Oracle Cloud region, [backend-oracle-cloud.md](backend-oracle-cloud.md)).
2. Note its **host**, **database name**, and the **owner role and password**: the owner is the migration account (`db.migration-user` / `db.migration-password`).
3. Choose the **backend's account**: a name (`db.app-user`, such as `myapp_app`) and a password (`db.app-password`, `openssl rand -base64 32`; never a single quote `'`). **Don't create it**: the migrate step does, and keeps its password in step with the setting.

The owner account never goes to the backend: it owns the tables, and owners bypass row-level security ([migrations.md](../database/migrations.md#accounts-and-credentials)).

## 2. Migrate from GitHub Actions

The production database is migrated by a GitHub Actions job, **before** the new backend is deployed ([migrations.md](../database/migrations.md#production-migrate-in-ci-then-deploy)): `unobase migrate` with `UB_ENV=production`, the same command and the same Flyway as on your machine (`migrate.runner: download`, [migrations.md](../database/migrations.md#two-runners-migraterunner)). It reads the production database's settings from `unobase.yaml` ([below](#3-the-database-settings)), their `${…}` from the job's variables.

In the repository's settings, create an environment named `production` with the two passwords `unobase.yaml` names (`unobase init` writes them so):

| Secret | Value |
|---|---|
| `MYAPP_DB_MIGRATION_PASSWORD` | The owner account's password |
| `MYAPP_DB_APP_PASSWORD` | The backend's account's password, as chosen above: the migrate step gives it to the account |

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
      - run: npm ci   # @unobase/cli, and the framework's SQL with @unobase/core
      - name: Flyway's command line, downloaded once and kept (its version is the CLI's)
        uses: actions/cache@v6
        with:
          path: ~/.cache/unobase/flyway
          key: flyway-${{ hashFiles('node_modules/@unobase/cli/package.json') }}
      - name: Migrate the framework's SQL, then the project's unobase/db/
        working-directory: unobase
        env:
          UB_ENV: production
          MYAPP_DB_MIGRATION_PASSWORD: ${{ secrets.MYAPP_DB_MIGRATION_PASSWORD }}
          MYAPP_DB_APP_PASSWORD: ${{ secrets.MYAPP_DB_APP_PASSWORD }}
        run: npx unobase migrate
```

- **Only the database's secrets:** the migration reads the database's settings and `migrate.runner`, nothing else: the job needs none of the backend's other secrets (its auth secret, SMTP…).
- **Flyway** is downloaded at the first run (about 360 MB, its sha256 checked), then restored from the cache; a new `@unobase/cli` may bring another version, so the key follows it.
- **TLS:** as `db.ssl` says, the backend's: with `verify-full`, Flyway checks the server's certificate with its Java runtime's own list of authorities.
- **No seeds in production** ([database-structure.md](../database/database-structure.md#seeds--development-and-test-data-repeatable-never-in-production)): the data production needs is in the migrations. A staging database: its own GitHub environment and `UB_ENV: staging`, which runs its seeds.
- **From Linux on arm64** (an Ampere VM, GitHub's arm runners): Flyway has no download there; with Docker on the machine, set `migrate.runner: docker` for production (`environments.production` in `unobase.yaml`), and the same command runs Flyway's image, with the same settings, on the machine's network: a `db.host` of `localhost` (PostgreSQL on the VM, an SSH tunnel) works too.
- **A project inside a monorepo:** `working-directory` is its Unobase folder (`projects/<name>/unobase`).
- **A failed migration stops the workflow**: the next jobs don't run, and the running backend keeps the database it knows. Migrations must stay compatible with that running version: add before you remove ([migrations.md](../database/migrations.md#production-migrate-in-ci-then-deploy)).
- **The database must accept GitHub's runners**: hosted databases accept connections from anywhere by default. With an IP allow list, the runners' addresses change: allow them all, or migrate from the VM instead (the same command there).

## 3. The database settings

The migrate job and the backend read them from `unobase/unobase.yaml`; each connects with its own account: the migration with the owner, the backend with its own ([backend-oracle-cloud.md](backend-oracle-cloud.md#3-the-files-on-the-vm)):

```yaml
# unobase/unobase.yaml
db:
  host: ep-example-123456.eu-central-1.aws.neon.tech   # direct, not pooled
  port: 5432
  name: myapp
  app-user: myapp_app
  app-password: ${MYAPP_DB_APP_PASSWORD}
  migration-user: neondb_owner                         # the owner, the migrate job's account
  migration-password: ${MYAPP_DB_MIGRATION_PASSWORD}   # never given to the backend
  ssl: verify-full
migrate:
  runner: download
```

- **`db.ssl`**: `verify-full` encrypts and checks the server's certificate against a list of authorities (the backend: Node's; the migration: its Java runtime's); `require` encrypts without checking. `disable`: no TLS (this machine's database), which a hosted database refuses.
- **Migrate first:** the backend doesn't migrate, nor check that the database is up to date: keep the migrate job before the deploy, so the backend never runs against old tables ([migrations.md](../database/migrations.md#production-migrate-in-ci-then-deploy)).

## Backups

- **The provider's**: hosted databases keep a history to restore from (point-in-time restore). Check how far back the plan goes.
- **Your own copy, if you want one**: a scheduled workflow running `pg_dump` with the owner account, the dump stored elsewhere (an R2 or S3 bucket).
- **Files are not in the database**: back up the storage too, unless it is a bucket that keeps its own copies ([storage.md](../features/storage.md)).
