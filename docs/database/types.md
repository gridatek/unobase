# Values in JavaScript

What a column's value is in your backend's code, through core's database pool (`db.asUser`, `db.asSystem`, a job's `job.db`, `db.sql`).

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

- **Temporal, not `Date`.** Node 26 has it built in. A Temporal value's JSON is its ISO text, so `c.json(row)` sends what the database's own JSON does. Arrays of these types are arrays of Temporal values; `NULL` is `null`.
- **As parameters:** a Temporal value is sent as its ISO text, which PostgreSQL reads (`WHERE created_at > ${since}`). A `Date` still works.
- **`bigint` is a `number`:** exact up to 2^53 (9,007,199,254,740,991), which counts (`count(*)`) and ids never reach. Past it, the query fails (`… is past 2^53: a number can't hold it exactly. Cast it to text in SQL`) instead of giving a wrong number.
- **`numeric` is a `string`:** a `number` would round it (`0.1 + 0.2`, or past 15 digits). Calculate with a decimal library.
- **`interval`:** the connections set `IntervalStyle` to `iso_8601`, the text `Temporal.Duration` reads. An interval whose parts have different signs (`1 day -2 hours`) has no Temporal duration and fails.
- **Better Auth** (the auth piece) has its own pool, with postgres.js' own types (`Date`), which it expects: its connections, up to `db.pool-size`, are opened when used.
