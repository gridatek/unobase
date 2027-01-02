# Types: the same in the frontend and the backend

One file of TypeScript types for a project, written from its database by [Supabase's generator](https://www.npmjs.com/package/@supabase/typegen) (`@supabase/typegen`): its tables, views, composite types, enums and SQL functions. `unobase types` runs it on your local database, with nothing to configure but where the file goes.

It is the file a Supabase project has, so what you know or read about it applies here: `Database`, `Tables<'projects'>`, `Enums<'order_status'>`…

## `unobase types`

```yaml
# unobase.yaml
types:
  out: ../shared/types.ts          # a monorepo: one file, imported by the frontend and the backend
  # out:                           # a standalone frontend and backend: the same file in each
  #   - ../frontend/src/app/types.ts
  #   - ../backend/src/types.ts
```

**After changing a table or a SQL function:** `unobase migrate`, then `unobase types` (with Nx: `nx run <project>-unobase:types`), and commit the file with the SQL change. `unobase types --check` fails when a file is out of date: CI runs it (`types-check`), so a SQL change without updated types can't be merged.

```ts
// The frontend: the client knows your functions, their arguments and their results.
import type { Database, Tables } from '../../../shared/types';

const client = createClient<Database>();
const projects: Tables<'projects'>[] = await client.rpc('list_my_projects');
projects[0].created_at; // '2026-12-18T14:32:40.038123+00:00'

// The backend: the same functions, once it has the types (backend.md), and its own queries, typed with the same rows.
import type { Tables } from '../../shared/types.ts';

const project = await ub.db.fn.create_project({ project_name: 'Website' });
const [row] = await ub.db.transaction(
  (sql) => sql<Pick<Tables<'projects'>, 'id' | 'name'>[]>`SELECT id, name FROM public.projects …`,
);
```

| In SQL | In TypeScript |
|---|---|
| A table or a view, `public.projects` | `Tables<'projects'>`; to insert or update a row of a table: `TablesInsert<'projects'>`, `TablesUpdate<'projects'>` |
| An enum, `public.order_status` | `Enums<'order_status'>`; its values, in a list: `Constants.public.Enums.order_status` |
| A composite type, `public.profile` | `CompositeTypes<'profile'>` |
| One of another schema, `reports.totals` | `Tables<{ schema: 'reports' }, 'totals'>` |
| A SQL function, `fn.create_project` | `client.rpc('create_project', { project_name })`; in the backend, `ub.db.fn.create_project({ project_name })`, once [it has the types](../get-started/backend.md#your-sql-functions-ubdbfn) |

A shorter name for your app is a line of TypeScript: `export type Project = Tables<'projects'>;`.

- **Everything of your project's schemas,** used by a function or not; not the framework's (`ub`), nor Flyway's history.
- **The SQL functions the API has,** no other: `unobase types` names those it leaves out, with [the reason](../get-started/backend.md#what-is-exposed).
- **The framework's own types** (`User`, `StoredFile`) come from `@unobase/client`.
- **What your own routes answer** is typed in your code ([client.md](../get-started/client.md#your-own-routes)).
- **No backend has to be running,** only the local database (`unobase up`).
- **A monorepo's shared folder** (the demo's `projects/demo/shared/`): a `package.json` with `"type": "module"`; the frontend's `tsconfig.app.json` includes it (`"include": ["src/**/*.ts", "../shared/**/*.ts"]`, `rootDir` the project's folder).

## What may be `null`

- **A table's column** without `NOT NULL` is `| null`.
- **A view's column** is never null when it is a table's `NOT NULL` column (not one of an outer join), a constant or a `count(…)`. The generator reads the view to know. For one it can't tell, such as a computed value, say it in the column's comment:

  ```sql
  COMMENT ON COLUMN public.order_lines.total_cents IS '@notNull';
  ```
- **The columns of `RETURNS TABLE`** are all `| null`, but those the function's comment names: `COMMENT ON FUNCTION fn.totals() IS E'The totals.\n@notNull day, amount';` (`@notNull` alone: all of them), and those PostgreSQL knows, in a body written `BEGIN ATOMIC … END`: a `NOT NULL` column, a `count(…)`. The only difference with Supabase's own file, which never says that they may be null.
- **A composite type's fields** are all `| null`: PostgreSQL has no `NOT NULL` for them. So let a function answer a table or a view, not a composite type. The shop does: `fn.my_orders` returns `SETOF public.order_lines`, a view of the orders with their product (`projects/shop/unobase/db/functions`).

  ```sql
  CREATE OR REPLACE VIEW public.order_lines WITH (security_invoker = true) AS …
  ```

  **`security_invoker = true` matters:** without it, a view reads the tables with its owner's rights, and their policies don't protect the rows ([views](database-structure.md#views)).
- **`SETOF` is always a list,** with `ROWS 1` too.
- **A function's result** is typed without `null`, though a SQL function can always answer it. For **a row or none**, declare it `RETURNS SETOF`: the answer is an array, empty when there is none. In dev mode, the backend's log names a function that answers `null` ([openapi.md](openapi.md#hints)).
- **An argument** never takes `null` in the types. Give it `DEFAULT NULL`, and leave it out of the call.

`json` and `jsonb` are `Json`: any value. Say what yours is where you read it: `row.settings as unknown as Settings`.

## Values in JavaScript

What a value is in your code: the same in the backend (`db.transaction`, `db.asUser`, `db.asSystem`, `db.sql`) and in the frontend, through the client.

| PostgreSQL | JavaScript | For example |
|---|---|---|
| `timestamptz` | `string` | `'2026-12-18T14:32:40.038123+00:00'` |
| `timestamp` | `string` | `'2026-12-18T14:32:40.038123'` |
| `date`, `time` | `string` | `'2026-12-18'`, `'14:32:40'` |
| `interval` | `string` | `'P1DT2H'` |
| `bigint` | `number`, an error past 2^53 in the backend | `42` |
| `numeric` | `number` | `19.99` |
| others | postgres.js' own (`integer` a number, `jsonb` its value, arrays arrays…) | |

- **Dates are the text PostgreSQL writes in JSON,** [in UTC](dates.md). Make of it what your app uses: `Temporal.Instant.from(project.created_at)` ([each type's own](dates.md#postgresql-and-temporal)), or a library's. Angular's `date` pipe takes it as it is.
- **As parameters:** a text PostgreSQL reads, the one a query gave for example (`WHERE created_at > ${since}`), or a `Date`. A `timestamptz`'s text says its time zone, a `timestamp`'s has none, or [it is refused](dates.md#in-the-api-and-node).
- **Microseconds are kept** in the text; a `Date` has milliseconds.
- **`bigint` is a `number`:** exact up to 2^53 (9,007,199,254,740,991), which counts (`count(*)`) and ids never reach. Past it, a query of the backend fails (`… is past 2^53: a number can't hold it exactly. Cast it to text in SQL`) instead of giving a wrong number. A function's result is JSON, in `client.rpc` and `ub.db.fn`: there, cast it to `text` yourself.
- **`numeric` is a `number`,** exact to about 15 digits. For more, or to calculate with a decimal library, cast it to `text` in SQL.
- **Better Auth** (the auth feature) has its own pool, with postgres.js' own types (`Date`), which it expects: up to `db.pool-size` connections too, opened when used. So a backend with the auth feature can hold up to **twice `db.pool-size`** connections, and three: [how many to plan](../deploy/README.md#under-load).
