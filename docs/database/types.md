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
- **`interval`:** the connections set `IntervalStyle` to `iso_8601`. PostgreSQL signs each part (`P-1DT-2H`), Temporal the whole (`-P1DT2H`): a negative interval is converted, both ways. One whose parts have different signs (`1 day -2 hours`) has no Temporal duration: the query fails, saying so.
- **Years before 1 and past 9999** are converted, both ways: `0044-03-15 BC` is `-000043-03-15` (ISO 8601 counts 1 BC as year 0), `10000-01-01` is `+010000-01-01`. Beyond Temporal's range (about 271,821 years either way), the query fails.
- **`infinity` and `-infinity`** (`timestamptz`, `timestamp`, `date`): no Temporal value is infinite, so the query fails, saying so. For "valid until further notice", use `NULL`, or cast the column to `text` in that query.
- **Microseconds are kept:** PostgreSQL's timestamps have them, and so do Temporal values, and their JSON (`"2026-12-18T14:32:40.038123Z"`), where a `Date` had milliseconds. Your endpoints' and the admin's JSON carry them.
- **Better Auth** (the auth piece) has its own pool, with postgres.js' own types (`Date`), which it expects: up to `db.pool-size` connections too, opened when used. So a backend with the auth piece can hold up to **twice `db.pool-size`** connections: count them against your PostgreSQL's `max_connections` (a hosted one's is often low).
