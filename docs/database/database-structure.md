# Database Structure

> Status: built: the folders, the schema rule and its checks.

See also: [architecture.md](../contributing/architecture.md) · [backend.md](../get-started/backend.md)

All database code is SQL, versioned in Git, and applied by **Flyway**.
Business logic lives in **PostgreSQL functions**, kept separate from the table schema.
Only `backend` connects to the database (see [Access rule](../contributing/architecture.md#access-rule)).

## Folder layout

Each project's database code lives in a `unobase/db/` folder inside the project (see [Project structure](../contributing/architecture.md#project-structure)).

```text
projects/
└── <project>/
    └── unobase/
        └── db/
            ├── migrations/      (V__ tables, their RLS policies, data production needs)
            ├── functions/       (R__ SQL functions)
            └── seeds/           (R__ data, never in production)
                ├── shared/      (every environment but production)
                ├── local/
                └── staging/
```

## Folders

### `migrations/` — the schema (versioned, and repeatable if you choose)

- Flyway **versioned** scripts: `V<version>__<name>.sql`
- Contains table DDL: `CREATE TABLE`, `ALTER TABLE`, indexes, constraints, and each table's **row-level security**: `ENABLE ROW LEVEL SECURITY` and its policies ([below](#policies-your-choice-and-the-recommended-way)).
- Each script runs **once**, in order. Once applied, it is never edited — changes go in a new script.
- One migration per change, not one per kind of SQL: a new table comes with its policies, in the same file.
- It can also hold **repeatable** files, `R__1_<order>_<name>.sql` ([naming](#naming-rule-for-repeatable-scripts)): re-applied when the file changes, after the versioned ones.

#### Organizing `migrations/`: your choice

`migrations/` holds the schema, organized as you choose: tables, row-level security, triggers, the functions the schema uses, in versioned or repeatable files. **One rule: the API is not here.** Exposed functions, the hooks the framework calls, and the functions only they use go in `functions/`: they are the app's logic, which may move to a backend one day.

What each kind of file means, to choose:

| | Versioned (`V__`) | Repeatable (`R__1_`) |
|---|---|---|
| **Runs** | Once, in order, in one transaction | Again whenever the file changes, after every versioned file |
| **A change** | A new file | An edit of the same file, which stays the current version |
| **Order** | Can use anything an earlier `V__` created | A `V__` can't use what it creates on a new database (a policy or a trigger calling its function): the `V__` runs first |
| **Triggers, policies** | Created or dropped once, explicitly | Recreated each time the file changes, a comment included, which locks the table; renamed, the old one stays unless the file drops it |

### `functions/` — business logic (repeatable)

- Flyway **repeatable** scripts: `R__<name>.sql`
- Contains SQL functions written with `CREATE OR REPLACE FUNCTION`.
- Re-applied automatically whenever the file changes. The file always describes the **current** version of the function.
- Kept apart from `migrations/`: functions do not live with the schema.

#### Removing a function

Delete its file, and drop the function in a new migration:

```sql
DROP FUNCTION IF EXISTS public.hello(text);
```

- **`IF EXISTS`:** a new database never had it (its file is gone, and migrations run before the files).
- **The argument types, exactly:** `hello(name text DEFAULT 'world')` is `hello(text)`. With other types, the statement names another function, and `IF EXISTS` hides the mistake: nothing is dropped, without an error. Check with `\df public.hello` in psql.

- **Deleting the file alone doesn't drop the function:** Flyway never removes what a file created. An exposed function would stay callable at `/rpc`. `unobase migrate` warns about each function in `public` or `protected` that no SQL file creates anymore (the project's and the framework's: migrations, functions, seeds), until a migration drops it:

  ```text
  unobase: warning: public.hello: no SQL file creates this function anymore, still exposed at /rpc: drop it in a migration (…)
  ```

  It compares names, not arguments: an old overload left behind (`hello()` after `hello(text)`) isn't caught.
- **Deleting the file doesn't block anything:** Flyway ignores a repeatable file deleted since it ran (`repeatable:missing`), and so does the backend's startup check. Without that, every database that ran it, local, staging and production, would refuse to migrate.
- Renaming a function, or changing its arguments, is the same: `DROP FUNCTION IF EXISTS` the old one in a migration, the file creates the new one.

### Policies: your choice, and the recommended way

A policy is a table's second lock: the functions filter their rows themselves, and one simple policy per table of users' data catches the one that forgot ([whose rows](../auth/authentication.md#whose-rows)).

Policies go in `migrations/`, in a versioned or a repeatable file, as you choose ([organizing `migrations/`](#organizing-migrations-your-choice)). There is no `policies/` folder: one with files in it is refused.

**Recommended: in the versioned migration of their table.** A migration runs in one transaction: the table appears with its policies, or not at all, never without them; each change is written once, in order; and the table is locked only when a policy really changes.

```sql
CREATE TABLE protected.projects (
    id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id uuid NOT NULL REFERENCES ub_auth.users (id) ON DELETE CASCADE,
    name     text NOT NULL
);

ALTER TABLE protected.projects ENABLE ROW LEVEL SECURITY;

CREATE POLICY own_projects ON protected.projects
    USING (owner_id = ub_auth.user_id())
    WITH CHECK (owner_id = ub_auth.user_id());
```

- **Changing a policy** is a new migration: `DROP POLICY`, then `CREATE POLICY` (PostgreSQL has no `CREATE OR REPLACE POLICY`). **Renaming** one is the same: the old name is dropped there, explicitly. A policy left behind would still grant what it granted: permissive policies add up (OR).
- **Changing a column a policy uses** (its type, or dropping it): PostgreSQL refuses while the policy uses it. The migration drops the policy, changes the column, then creates the policy again, in that order. Never `DROP COLUMN … CASCADE`: it silently removes the policy.

**Or in a repeatable file** (`R__1_`), for instance one per table, `DROP POLICY IF EXISTS` then `CREATE POLICY`: the file always shows the table's current policies. What it costs:

- **A lock at each change of the file**, a comment or a space included: every policy in it is recreated.
- **A renamed policy stays**, still granting, unless the file drops the old name too.
- **It runs after every versioned file:** a migration that changes a column its policies use must drop them first, and they come back only if the file changed in the same release. On a new database the table exists without its policies until the file runs, in the same `unobase migrate`.

**Either way:**

- **A policy that calls a helper function** (`protected.is_member(team_id)`): the function must exist when the policy is created. It is the schema's, not the API's: create it in a migration before the policy (the same `V__`, or the repeatable file that creates the policy). The framework's functions (`ub_auth.user_id()`, `ub_auth.has_role()`) always exist: its SQL runs first.
- **A lock:** creating or dropping a policy locks its table, reads included, until the migration ends. It is brief, but it waits for the queries running on the table, and the queries that arrive meanwhile wait behind it: change policies when no long query runs.
- **Seeing a table's current policies:** in the database, `\d protected.projects` in psql or `SELECT * FROM pg_policies`, or in the [admin](../features/admin.md).

### `seeds/` — development and test data (repeatable, never in production)

| Folder | Loaded in | Purpose |
|---|---|---|
| `shared/` | every environment but production | Test accounts and data local and staging both use |
| `local/` | local development | Dev fixtures |
| `staging/` | staging | QA / test data |
| `<your own>/` | that environment | Any other environment of the project (`qa/`, `demo/`…): [configuration.md](../get-started/configuration.md#dev-mode-and-environment) |

- Each migration run loads `shared/`, then the folder matching the active environment (`UB_ENV`).
- Seeds are repeatable, so they re-run when changed and must be safe to run more than once (`ON CONFLICT DO NOTHING`, or an upsert). Removing a line doesn't remove its row where it already ran, nor does deleting a seed file, which blocks nothing (Flyway ignores it).
- **Never in production** (`UB_ENV=production`): a production database changes on its own (admins edit rows, users delete theirs), and a seed run again could overwrite those edits, or fail and stop the migrate step. There is no `seeds/production/`: the CLI refuses one with seed files in it, and `unobase new seed --env production`.
- **Data production needs** (plans, countries, a login server's apps) goes in a migration: it runs once in every environment, then the data is the database's. Data that differs per environment, such as production addresses, is written once by hand (psql) or by the app itself.
- **Only the name `production` counts:** call your production environment `production`, not `prod` or `prod-eu`, or its seeds would run.

## Postgres schemas

> "Schema" here means a **namespace (folder) inside the database**, not the table structure.

### The rule

> **Only functions in `public` are exposed. No other schema ever is.**

`protected` is the project's own: never exposed, but used by the framework, which calls the project's hooks there. The name says nothing about row-level security: a table there has policies only if the project writes them ([in its migrations](#policies-your-choice-and-the-recommended-way)).

| Schema | Contains | Created by | Reachable by clients |
|---|---|---|---|
| `public` | Only the functions exposed as the API | PostgreSQL (always exists) | Yes, as `POST /rpc/<function_name>` |
| `protected` | Project tables, internal helper functions and the project's hooks (`realtime_authorize()`, `realtime_presence_state()`, `auth_email()`, `job_<kind>()`) — the **default** schema | The framework | **Never** directly |
| `ub_auth` | `users`, `sessions`, helper `ub_auth.user_id()` (see [authentication.md](../auth/authentication.md)) | The framework | **Never** directly |
| `ub_storage` | `files`, and `is_my_public_file(id)` and `public_path(id)` for the project's functions (see [storage.md](../features/storage.md)) | The framework | **Never** directly |
| `ub_realtime` | `events`, `presence`, `publish()`, `notify_user()` (see [realtime.md](../features/realtime.md)) | The framework | **Never** directly (SQL publishes through `ub_realtime.publish()`) |
| `ub_jobs` | `jobs`, `schedules`, `enqueue()`, `schedule()` (see [jobs.md](../features/jobs.md)) | The framework | **Never** directly (SQL enqueues through `ub_jobs.enqueue()`) |
| `ub_email` | Only functions: `send()`, `send_to_user()` (see [email.md](../features/email.md)) | The framework | **Never** directly (SQL sends through `ub_email.send()`) |
| `ub_flyway` | The history table of the framework's SQL, `schema_history` (see [migrations.md](migrations.md#the-frameworks-sql)) | The framework | **Never** |
| *any other* | The developer may create more schemas (e.g. `billing`, `catalog`, even `jobs`) to organize a bigger project: every name without the `ub_` prefix is the project's | The developer | **Never** directly |

Signup, login and file upload are `backend` endpoints, not SQL functions — so `ub_auth` and `ub_storage` never need to be exposed.

```text
database
├── public
│     ├── public.create_project()    → POST /rpc/create_project
│     └── public.list_my_projects()  → POST /rpc/list_my_projects
├── protected
│     ├── protected.projects           (table)
│     ├── protected.some_helper()      (internal helper)
│     ├── protected.realtime_authorize()  (a hook, called by the framework)
│     ├── protected.realtime_presence_state()  (a hook, if the project writes one)
│     └── protected.job_summarize_project()  (a SQL job handler)
├── auth
│     ├── ub_auth.users, ub_auth.sessions, ub_auth.tokens, ub_auth.user_roles  (tables)
│     └── ub_auth.user_id(), ub_auth.email_verified(), ub_auth.has_role()  (helpers)
├── storage
│     └── ub_storage.files              (table)
├── realtime
│     ├── ub_realtime.events, ub_realtime.presence  (tables)
│     └── ub_realtime.publish(), ub_realtime.notify_user()
├── jobs
│     ├── ub_jobs.jobs, ub_jobs.schedules  (tables)
│     └── ub_jobs.enqueue(), ub_jobs.schedule(), ub_jobs.unschedule()
└── flyway
      └── ub_flyway.schema_history     (the framework's migration history)
```

### Handled by the framework

- Creates the `protected` schema before the project's first migration runs (`public` exists in every database).
- Exposes **only** functions in `public` at `/rpc/*`. Every other schema is unreachable from outside — the framework only looks at `public`, so new schemas need no configuration.
- Sets `protected` as Flyway's **default schema**: anything created without a schema prefix lands in `protected`, so nothing is exposed by accident. Exposing a function always requires writing `public.` explicitly.
- Never exposes functions that belong to a Postgres extension, even if the extension was installed in `public`.
- **Rejects tables in `public`** — a table there is almost always a mistake. The migration fails with an error naming the table(s) (`afterMigrate.sql` callback, see [migrations.md](migrations.md#bootstrap-shared-sql-callbacks)), and the app also refuses to start on such a database.

### What the developer writes

```text
migrations/  →  CREATE TABLE protected.projects ...
                ALTER TABLE protected.projects ENABLE ROW LEVEL SECURITY;
                CREATE POLICY ... ON protected.projects ...
functions/   →  CREATE OR REPLACE FUNCTION public.create_project ...   (exposed)
                CREATE OR REPLACE FUNCTION protected.current_user_id ... (internal)
```

RLS policies have no schema of their own: a policy is attached to its table, so it lives wherever the table lives (`protected`), and is written in the table's migrations.

### Names reserved by the framework: the `ub_` prefix

Any **table** name is free for the project: its tables live in `protected` or its own schemas, so `protected.users` doesn't clash with the framework's `ub_auth.users`. Table prefixes aren't needed: the schema is the namespace.

The framework's **schemas** all start with `ub_` (`ub_auth`, `ub_storage`, `ub_realtime`, `ub_jobs`, `ub_email`, `ub_flyway`), so every other schema name belongs to the project: a job-offers app can have its own `jobs` schema. `protected` and `public` keep their fixed roles. Decided 2026-12-05, before anything depended on the old plain names (`auth`, `jobs`, …):

- **Clear ownership:** the framework changes the `ub_` schemas, the project never has to; its own SQL lives everywhere else. That line matters once framework updates bring SQL changes to existing projects.
- **No silent clash:** with plain names, a project's `CREATE SCHEMA IF NOT EXISTS jobs` would quietly put its tables into the framework's schema.
- **Small cost:** three characters where the project's SQL calls the framework (`ub_auth.user_id()` in policies).
- **Rejected:** plain reserved names, as Supabase does (`auth`, `storage`: shortest SQL, but the two problems above); one `unobase` schema for everything (mixes the modules and their grants); configurable names (placeholders in every SQL file and in the backend).

The grants callback treats every `ub_` schema as reserved to the application ([migrations.md](migrations.md)).

## Where Flyway runs

Flyway runs **before** the app starts, never inside it: two migrate services in Docker Compose (local, CI: the framework's SQL, then the project's `unobase/db/`) and a GitHub Actions step before the deploy (production). Roles, grants and the `public` check are the framework's Flyway SQL callbacks (`framework/packages/core/sql/callbacks/`). The app only checks at startup that nothing is pending. See [migrations.md](migrations.md).

## Execution order

1. `migrations/` — pending versioned scripts, in version order
2. Repeatable scripts (`functions/`, `seeds/shared/`, `seeds/<env>/`) — any whose content changed, in name order (see below)

## Naming rule for repeatable scripts

Flyway runs all repeatable (`R__`) scripts from all folders **together, sorted alphabetically by name** — the folder they are in does not matter. Two problems follow:

- **Order:** the API's functions may rely on the schema's; a seed, on both.
- **Duplicates:** two `R__` files with the same name in different folders (e.g. `functions/R__projects.sql` and `seeds/shared/R__projects.sql`) make Flyway fail.

To solve both, every repeatable script follows this pattern:

```text
R__<group>_<order>_<name>.sql
```

| Part | Meaning |
|---|---|
| `<group>` | One digit, fixed per folder (table below) — guarantees folders run in the right order |
| `<order>` | Three digits, position inside the folder — numbered in steps of 10 to leave room (`010`, `020`, `030`…) |
| `<name>` | Short snake_case description |

| Group | Folder | Runs |
|---|---|---|
| `1` | `migrations/` | first: the schema's repeatable files, if you use any ([your choice](#organizing-migrations-your-choice)) |
| `2` | `functions/` | then: the API |
| `3` | `seeds/shared/` | after functions |
| `4` | `seeds/<env>/` | last |

Examples:

```text
migrations/R__1_010_schema_helpers.sql
functions/R__2_010_current_user_id.sql
functions/R__2_020_create_project.sql      (uses current_user_id → higher number)
seeds/shared/R__3_010_countries.sql
seeds/local/R__4_010_demo_users.sql
```

`unobase new migration|function|seed <name>` creates the file with the next number ([cli.md](../get-started/cli.md)).

Notes:

- Versioned scripts (`V__`) in `migrations/` always run **before** all repeatable scripts, so functions can rely on the tables existing.
- When a repeatable script changes, **only that script** re-runs. Scripts that depend on it are not re-run automatically.

