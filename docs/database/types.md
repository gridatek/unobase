# Types: the same in the frontend and the backend

One set of TypeScript types for a project, generated from its database: its tables, views, composite types and enums, its exposed SQL functions, and its backend's own endpoints. The frontend and the backend use the same ones, and get the same values: dates and times are Temporal values, `bigint` a `number`, `numeric` a `string` ([Values in JavaScript](#values-in-javascript)).

## Generated: `unobase types`

```yaml
# unobase.yaml
types:
  out: ../shared/types.ts          # a monorepo: one file, imported by the frontend and the backend
  # out:                           # a standalone frontend and backend: the same file in each
  #   - ../frontend/src/app/types.ts
  #   - ../backend/src/types.ts
  name: DemoFunctions               # the SQL functions' map
  endpoints: DemoEndpoints          # your backend's endpoints' map (with spec)
  spec: ../backend/openapi.yaml
```

**After changing a table or a SQL function:** `unobase migrate`, then `unobase types` (with Nx: `nx run <project>-unobase:types`), and commit the file with the SQL change. `unobase types --check` fails when a file is out of date: CI runs it (`types-check`), so a SQL change without updated types can't be merged.

```ts
// projects/demo/shared/types.ts (generated)
/** A project, owned by one user. */
export interface Project {
  id: string;
  /** The user who created the project. */
  ownerId: string;
  /** From 1 to 200 characters. */
  name: string;
  createdAt: Temporal.Instant;
  /** Filled in the background shortly after the project is created (a job). Null until then. */
  summary: string | null;
}

/** A row of protected.projects, as SQL gives it. */
export interface ProjectRow {
  id: string;
  owner_id: string;
  name: string;
  created_at: Temporal.Instant;
  summary: string | null;
}

export interface DemoFunctions {
  /** Creates a project owned by the logged-in user. */
  create_project: { args: { projectName: string }; returns: Project };
  list_my_projects: { args: {}; returns: Project[] };
  // …
}

/** Where the results hold values JSON can't carry (dates, bigint, numeric): for the client, createClient({ values }). */
export const values = {
  functions: {
    create_project: { createdAt: 'instant' },
    list_my_projects: [{ createdAt: 'instant' }],
    // …
  },
  endpoints: {},
} as const;
```

```ts
// The frontend: the client reads the results as the types say.
import { type DemoEndpoints, type DemoFunctions, values } from '../../../shared/types';
const client = createClient<DemoFunctions, DemoEndpoints>({ values }); // required with the types
const [project] = await client.rpc('list_my_projects', {});
project.createdAt; // Temporal.Instant

// The backend: its own queries give SQL's rows.
import type { ProjectRow } from '../../shared/types.ts';
const [row] = await db.asUser(user.id, (sql) => sql<Pick<ProjectRow, 'id' | 'created_at'>[]>`SELECT id, created_at FROM protected.projects …`);
row.created_at; // Temporal.Instant
```

**Two types per table and view,** because the API and SQL name the columns differently ([backend.md](../get-started/backend.md#endpoints)):

| | What it is | Columns | Used by |
|---|---|---|---|
| `Project` | Its JSON, as the API answers it | `createdAt` | `client.rpc`'s results, the frontend |
| `ProjectRow` | Its row, as SQL gives it | `created_at` | The backend's own queries (`db.asUser`, `db.asSystem`, `job.db`) |

The values are the same in both, except a column of a composite type: an object in the JSON, in a row the text PostgreSQL writes (`(1,a)`), so a `string`.

**A composite type is what a function answers,** when that isn't the table as it is: name it as one of them, in the singular, with no suffix. It has no rows, so it gives one type, its JSON:

```sql
CREATE TABLE protected.tickets (…);                              -- stored: TicketRow
CREATE TYPE protected.ticket AS (…, customer_email text);        -- answered: Ticket
CREATE FUNCTION public.my_tickets() RETURNS SETOF protected.ticket …
```

`Ticket` is then the type's JSON, and the table `tickets` gives only `TicketRow` (if functions return the table and not the type, `Ticket` is the table's). If they return both, the command stops: rename one.

- **Every table, view, composite type and enum** of the project's schemas, used by a function or not; not the framework's (`ub_`), nor Flyway's history. A partitioned table gives one type, its partitions none.
- **Names:** singular (`protected.projects` → `Project`, `statuses` → `Status`, simple English rules); the same name in two schemas gets each its schema in front (`PrivateStatus`, `OtherStatus`). **Two that still give the same name stop the command**, naming both: rename one. A table `tickets` and a type `ticket` don't ([above](#generated-unobase-types)); a type `ticket_row` does, `TicketRow` being the rows of `tickets`.
- **Enums:** a named type, written once: `CREATE TYPE protected.order_status AS ENUM ('pending', 'done')` → `export type OrderStatus = 'pending' | 'done';`. Named as written (not made singular: `analysis` is `Analysis`), with its schema in front when a table has that name already; no values: `never`.
- **`NULL`:** a column without `NOT NULL` is `| null`. A view's columns are all `| null` (PostgreSQL marks none `NOT NULL`), and so are a composite type's: say which never are with the `@not-null` hint ([openapi.md](openapi.md#hints)), e.g. `COMMENT ON VIEW protected.totals IS E'Totals.\n@not-null day, amount';`. Function results are typed without `null`: SQL can't declare a function that never returns null, and most never do (the OpenAPI document keeps it).
- **The framework's own types** (`User`, `StoredFile`) come from `@unobase/client`, imported when a function uses them; a project's own `users` table keeps `User`, and the client's is imported as `UnobaseUser`.
- **The values map** (`values`): per function and endpoint, where its result holds a date, a `bigint` or a `numeric`. A typed client is given it (`createClient<DemoFunctions>({ values })`; without it, it doesn't compile): the types promise what only the map delivers. An untyped client's results are what JSON gives (ISO strings, numbers). The framework's own results (files, passkeys, consents) are read so without it. Realtime messages are not: their payload is your JSON, with no schema.
- **How:** `framework/packages/openapi/src/cli/types.ts` connects to the local database (after `unobase up`), builds the document with the framework's code (the same as `/openapi.json`, with every type and the formats that tell their values apart), and writes the file. No backend has to be running. A small generator of our own (`framework/packages/openapi/src/types.ts`): the output must have the client's shape (`{ args, returns }` per function), which general OpenAPI generators don't produce.
- **A monorepo's shared folder** (the demo's `projects/demo/shared/`): a `package.json` with `"type": "module"`; the frontend's `tsconfig.app.json` includes it (`"include": ["src/**/*.ts", "../shared/**/*.ts"]`, `rootDir` the project's folder). The frontends' TypeScript needs Temporal's types: `"lib": [..., "esnext.temporal"]`.

## Upgrading from `api-types` and `db-types`

- **The setting:** `api-types:` and `db-types:` in `unobase.yaml` become one `types:` (`out`, `name`, `endpoints`, `spec`); with Nx, the targets `api-types`, `db-types` become `types`, `types-check`. The old commands and keys fail, naming the new ones.
- **The names are singular:** the backend's `Projects` is `ProjectRow` (its queries' rows; `Project` is the JSON). A table `profiles` and a composite type `profile` keep their names: `Profile` is the type's JSON, `ProfileRow` the table's row.
- **The client:** a typed client is given `values`; its date fields (`createdAt`, `allowedAt`, `lastUsedAt`) are `Temporal.Instant`, not strings; add `esnext.temporal` to `lib`, and a polyfill for browsers without Temporal.

## Values in JavaScript

What a column's value is in your code: in the backend, through core's database pool (`db.asUser`, `db.asSystem`, a job's `job.db`, `db.sql`); in the frontend, through the client with the values map.

| PostgreSQL | JavaScript | JSON (what the API sends) |
|---|---|---|
| `timestamptz` | `Temporal.Instant` | `"2026-12-18T14:32:40.038Z"` |
| `timestamp` | `Temporal.PlainDateTime` | `"2026-12-18T14:32:40.038"` |
| `date` | `Temporal.PlainDate` | `"2026-12-18"` |
| `time` | `Temporal.PlainTime` | `"14:32:40"` |
| `interval` | `Temporal.Duration` | `"P1DT2H"` |
| `bigint` | `number`, an error past 2^53 | a number |
| `numeric` | `string`, exact | a number (in a function's JSON) |
| others | postgres.js' own (`integer` a number, `jsonb` its value, arrays arrays…) | |

- **Temporal, not `Date`.** Node 26 has it built in, and so do Chrome 144+ and Firefox 139+; Safari from 27.3. The frontends load a polyfill for the others ([client.md](../get-started/client.md#typed-functions)). Sent from the frontend, a Temporal value is written as PostgreSQL reads it, as core's pool does (BC years, negative durations). A Temporal value's JSON is its ISO text, so `c.json(row)` sends what the database's own JSON does. Arrays of these types are arrays of Temporal values; `NULL` is `null`.
- **As parameters:** a Temporal value is sent as its ISO text, which PostgreSQL reads (`WHERE created_at > ${since}`). A `Date` still works.
- **`bigint` is a `number`:** exact up to 2^53 (9,007,199,254,740,991), which counts (`count(*)`) and ids never reach. Past it, the query fails (`… is past 2^53: a number can't hold it exactly. Cast it to text in SQL`) instead of giving a wrong number.
- **`numeric` is a `string`:** a `number` would round it (`0.1 + 0.2`, or past 15 digits). Calculate with a decimal library. In the frontend, the client keeps the exact text of the JSON's number with `JSON.parse`'s source text: Chrome 114+, Firefox 135+, Node; not Safari's releases yet, where a number of more than about 15 digits reaches the client rounded (its text: `String(number)`). A `bigint` stays safe there: past 2^53 is an error. For exact `numeric` in Safari, cast it to `text` in the function.
- **`interval`:** the connections set `IntervalStyle` to `iso_8601`. PostgreSQL signs each part (`P-1DT-2H`), Temporal the whole (`-P1DT2H`): a negative interval is converted, both ways. One whose parts have different signs (`1 day -2 hours`) has no Temporal duration: the query fails, saying so.
- **Years before 1 and past 9999** are converted, both ways: `0044-03-15 BC` is `-000043-03-15` (ISO 8601 counts 1 BC as year 0), `10000-01-01` is `+010000-01-01`. Beyond Temporal's range (about 271,821 years either way), the query fails.
- **`infinity` and `-infinity`** (`timestamptz`, `timestamp`, `date`): no Temporal value is infinite, so the query fails, saying so. For "valid until further notice", use `NULL`, or cast the column to `text` in that query.
- **Microseconds are kept:** PostgreSQL's timestamps have them, and so do Temporal values, and their JSON (`"2026-12-18T14:32:40.038123Z"`), where a `Date` had milliseconds. Your endpoints' and the admin's JSON carry them.
- **Better Auth** (the auth piece) has its own pool, with postgres.js' own types (`Date`), which it expects: up to `db.pool-size` connections too, opened when used. So a backend with the auth piece can hold up to **twice `db.pool-size`** connections: count them against your PostgreSQL's `max_connections` (a hosted one's is often low).
