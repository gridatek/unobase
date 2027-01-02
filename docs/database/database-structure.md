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
DROP FUNCTION IF EXISTS fn.hello(text);
```

- **`IF EXISTS`:** a new database never had it (its file is gone, and migrations run before the files).
- **The argument types, exactly:** `hello(name text DEFAULT 'world')` is `hello(text)`. With other types, the statement names another function, and `IF EXISTS` hides the mistake: nothing is dropped, without an error. Check with `\df fn.hello` in psql.

- **Deleting the file alone doesn't drop the function:** Flyway never removes what a file created. An exposed function would stay callable at `/api/rpc`. `unobase migrate` warns about each function in `fn` or `ub` that no SQL file creates anymore (the project's and the framework's: migrations, functions, seeds), until a migration drops it:

  ```text
  unobase: warning: fn.hello: no SQL file creates this function anymore, still exposed at /api/rpc: drop it in a migration (…)
  ```

  It compares names, not arguments: an old overload left behind (`hello()` after `hello(text)`) isn't caught.
- **Deleting the file doesn't block anything:** Flyway ignores a repeatable file deleted since it ran (`repeatable:missing`), and so does the backend's startup check. Without that, every database that ran it, local, staging and production, would refuse to migrate.
- Renaming a function, or changing its arguments, is the same: `DROP FUNCTION IF EXISTS` the old one in a migration, the file creates the new one.

### Policies: your choice, and the recommended way

A policy is a table's second lock: the functions filter their rows themselves, and one simple policy per table of users' data catches the one that forgot ([whose rows](../auth/authentication.md#whose-rows)).

Policies go in `migrations/`, in a versioned or a repeatable file, as you choose ([organizing `migrations/`](#organizing-migrations-your-choice)). There is no `policies/` folder: Flyway wouldn't run its files.

**Recommended: in the versioned migration of their table.** A migration runs in one transaction: the table appears with its policies, or not at all, never without them; each change is written once, in order; and the table is locked only when a policy really changes.

```sql
CREATE TABLE public.projects (
    id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id uuid NOT NULL REFERENCES ub.users (id) ON DELETE CASCADE,
    name     text NOT NULL
);

ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;

CREATE POLICY own_projects ON public.projects
    USING (owner_id = ub.user_id())
    WITH CHECK (owner_id = ub.user_id());
```

- **Changing a policy** is a new migration: `DROP POLICY`, then `CREATE POLICY` (PostgreSQL has no `CREATE OR REPLACE POLICY`). **Renaming** one is the same: the old name is dropped there, explicitly. A policy left behind would still grant what it granted: permissive policies add up (OR).
- **Changing a column a policy uses** (its type, or dropping it): PostgreSQL refuses while the policy uses it. The migration drops the policy, changes the column, then creates the policy again, in that order. Never `DROP COLUMN … CASCADE`: it silently removes the policy.

**Or in a repeatable file** (`R__1_`), for instance one per table, `DROP POLICY IF EXISTS` then `CREATE POLICY`: the file always shows the table's current policies. What it costs:

- **A lock at each change of the file**, a comment or a space included: every policy in it is recreated.
- **A renamed policy stays**, still granting, unless the file drops the old name too.
- **It runs after every versioned file:** a migration that changes a column its policies use must drop them first, and they come back only if the file changed in the same release. On a new database the table exists without its policies until the file runs, in the same `unobase migrate`.

**Either way:**

- **A policy that calls a helper function** (`public.is_member(team_id)`): the function must exist when the policy is created. It is the schema's, not the API's: create it in a migration before the policy (the same `V__`, or the repeatable file that creates the policy). The framework's functions (`ub.user_id()`, `ub.has_role()`) always exist: its SQL runs first.
- **A lock:** creating or dropping a policy locks its table, reads included, until the migration ends. It is brief, but it waits for the queries running on the table, and the queries that arrive meanwhile wait behind it: change policies when no long query runs.
- **Seeing a table's current policies:** in the database, `\d public.projects` in psql or `SELECT * FROM pg_policies`.

**A table without row-level security** gets a warning from `unobase migrate`, which goes on; all of them are in one line:

```text
unobase: warning: public.plans, public.tags: no row-level security: a function that forgets its WHERE answers everyone's rows: enable it in a migration, with a policy, FOR SELECT USING (true) for rows that everyone may read (…)
```

- **A table of users' data:** the policy above.
- **Rows that are everyone's** (plans, countries): say so with a policy, and the warning stops. Keep its `FOR SELECT`: without it, `USING (true)` lets requests change the rows too.

  ```sql
  ALTER TABLE public.plans ENABLE ROW LEVEL SECURITY;
  CREATE POLICY everyone_reads ON public.plans FOR SELECT USING (true);
  ```

- **A partition** is named too: a function can read it by its own name, where its parent's policies don't apply. Enable row-level security on it, without a policy: its rows are then read through the parent only.
- **Only the tables requests can reach:** not the framework's, an extension's, or another app's in the same database.
- **It sees whether row-level security is on, not what the policies say.**

#### Views

**A view reads past the policies of its tables,** unless it says otherwise: PostgreSQL reads them as the view's owner, the migration account, whom policies don't stop. The table is protected, and a function that reads the view and forgets its `WHERE` still answers everyone's rows. Write `security_invoker = true` in each view, and its tables are read as whoever calls:

```sql
CREATE OR REPLACE VIEW public.order_lines WITH (security_invoker = true) AS
SELECT …
```

`unobase migrate` names the views that don't say, with their tables that have policies:

```text
unobase: warning: public.order_lines (public.orders): a view reads its tables past their policies: a function that forgets its WHERE answers everyone's rows: write it WITH (security_invoker = true), or security_invoker = false for rows that everyone may read (…)
```

- **Where to write it:** in the view's file when it is a repeatable one; otherwise in a new migration, `ALTER VIEW public.order_lines SET (security_invoker = true)`.
- **Rows that are everyone's** (a ranking, how many orders a product has): write `security_invoker = false`, and the warning stops. Choose its columns with care: a function can read them for anyone, and change them too when the view is a simple one, whatever the policies say.
- **A view over another view:** each says it for the tables it names itself. Only those to change are named.
- **A view that reads the framework's tables** (`ub.users`) can't be `true`: requests have no rights on them. For an address, use [`ub.user_email`](../auth/authentication.md#a-users-email-address); for a name, a table of yours.
- **A materialized view** has no policies, and no such option: it keeps a copy of everyone's rows. It isn't named, since nothing can be written in it: put in it only what everyone may read, or filter it in each function.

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

> **Only functions in `fn` are exposed. No other schema ever is.**

| Schema | Contains | Created by | Reachable by clients |
|---|---|---|---|
| `fn` | The API's functions, and nothing else (written in the project's `functions/` folder, as the hooks) | The framework | Yes, as `POST /api/rpc/<function_name>` |
| `ub` | The framework's tables and functions, and the project's hooks and SQL job handlers | The framework | **Never** |
| `public`, and any other | The project's tables and helper functions, organized as you want: all in `public`, or in your own schemas (`billing`, `catalog`…) | PostgreSQL, or you | **Never** |

- **`fn` is not "where functions go".** A policy's helper or a trigger's function is not the API: write it in `public` or your own schema. In `fn`, any logged-in user could call it.
- **A function without a schema prefix is not exposed:** it goes in `public`, PostgreSQL's default. Exposing one always takes writing `fn.`.
- **Hooks go in `ub`**, where the framework looks for them: `auth_email()`, `may_sign_up()` and `job_<kind>()` ([migrations.md](migrations.md#the-frameworks-sql)). Create nothing else there. `unobase migrate` warns about a hook in another schema, or with other arguments than the framework calls it with, which nothing would call, and about a function outside `fn` whose comment has `@public` or `@method`.
- **Not exposed doesn't mean without policies, nor with them:** a table has row-level security only if you write it ([in its migrations](#policies-your-choice-and-the-recommended-way)).

What `ub` holds:

| Feature | Tables | For your SQL |
|---|---|---|
| [Auth](../auth/authentication.md) | Better Auth's: `users`, `sessions`, `accounts`… | `user_id()`, `is_authenticated()`, `is_anonymous()`, `has_role()`, `has_role_or_throw()`, `email_verified()`, `user_email()`, `user_locale()`, `grant_role()` |
| [Storage](../features/storage.md) | `files` | `is_my_public_file()`, `claim_upload()`, `public_path()`, `thumbnail_path()`, `public_url()`, `thumbnail_url()` |
| [Your functions' limits](../get-started/backend.md#how-many-calls-rate-limit) | `call_counts` | none: `@rate-limit` in a comment |
| [A call sent twice](../get-started/backend.md#a-call-sent-twice-idempotency-key) | `call_answers` | none: the call's `Idempotency-Key` |
| [Realtime](../features/realtime.md) | `events`, `presence` | `publish()`, `notify_user()`, `broadcast()`, `publish_changes()`, `recheck_channel()` |
| [Jobs](../features/jobs.md) | `jobs`, `schedules` | `enqueue_job()`, `schedule_job()`, `unschedule_job()` |
| [Push notifications](../features/push.md) | `push_subscriptions`, `push_key`; each notification is a job | `send_push()` |
| [Email](../features/email.md) | none: each email is a job | `send_email()`, `send_email_to_user()`, `send_template()`, `send_template_to_user()` |
| [Audit log](audit-log.md) | `audit_log` | `audit_changes()`, `row_history()`, `impersonated_by()` |
| [Migrations](migrations.md#the-frameworks-sql) | `flyway_schema_history`, the framework's own | |

```text
database
├── fn
│     ├── fn.create_project()      → POST /api/rpc/create_project
│     └── fn.list_my_projects()    → POST /api/rpc/list_my_projects
├── public
│     ├── public.projects             (a table)
│     ├── public.some_helper()        (a helper)
│     └── public.flyway_schema_history  (the project's migration history)
└── ub
      ├── ub.users, ub.files, ub.jobs…  (the framework's tables)
      ├── ub.user_id(), ub.send_email()…  (the framework's functions)
      └── ub.auth_email()             (a hook, written by the project)
```

### Handled by the framework

- Creates `fn` and `ub` before the project's first migration runs.
- Exposes **only** the functions of `fn` at `/api/rpc/*`, but never one that belongs to a PostgreSQL extension. New schemas need no configuration.
- Gives requests access to the project's tables, in every schema (your policies still filter the rows), and none to the framework's.
- **Only to tables the migration account owns**, as every table a migration creates. In a database shared with another app, give that app an account of its own: requests (the role `ub_caller`) and the backend's account get no rights on its tables. If both apps use the same account, they can read and change its tables too, its users' included (visitors reach none of them directly: only your functions and your backend's code do).
- **A table of another account gets no rights:** one a migration gives away (`ALTER TABLE … OWNER TO …`), or one created by hand with another account. Grant them yourself, in that migration or with that account: `GRANT SELECT, INSERT, UPDATE, DELETE ON … TO ub_caller` (the backend's account has its rights too), `GRANT SELECT ON … TO ub_reader` for [your AI assistant](../get-started/cli.md#your-ai-assistant), and `USAGE` on the sequence of a `serial` column.
- **Rejects tables in `fn`:** the migration fails with an error naming them (`afterMigrate.sql` callback, see [migrations.md](migrations.md#bootstrap-shared-sql-callbacks)).

### What the developer writes

```text
migrations/  →  CREATE TABLE public.projects ...
                ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
                CREATE POLICY ... ON public.projects ...
functions/   →  CREATE OR REPLACE FUNCTION fn.create_project ...   (exposed)
                CREATE OR REPLACE FUNCTION public.current_user_id ... (internal)
```

RLS policies have no schema of their own: a policy is attached to its table, so it lives wherever the table lives, and is written in the table's migrations.

### Names reserved by the framework: `fn` and `ub`

Every other schema name is the project's, and any table name is free in it: `public.users` or `public.jobs` don't clash with `ub.users` and `ub.jobs`. In `ub`, a later release may add tables and functions, so create only the hooks there.

## Where Flyway runs

Flyway runs **before** the app starts, never inside it: `unobase migrate`, on your machine, in CI, and in a GitHub Actions step before the deploy in production. It applies the framework's SQL, then the project's `unobase/db/`. Roles, grants and the `fn` check are the framework's Flyway SQL callbacks (`framework/packages/core/sql/callbacks/`). See [migrations.md](migrations.md).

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

