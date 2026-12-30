# Dates and time zones

**One rule: everything is in UTC, in the database, in your server and in the API. The app converts, before it sends and when it shows:** only the app knows where its user is.

| Where | What you write |
|---|---|
| Database | `timestamptz` for a moment, `date` for a day without a time (a birthday), `time` for an hour (a shop opens at 9:00) |
| API and Node | A moment always has its time zone: `2026-12-30T09:00:00Z`. Without one, it is refused |
| App | `Temporal`, to send a moment and to show it in the user's time zone |

## In the database

```sql
CREATE TABLE public.meetings (
    id        uuid        PRIMARY KEY DEFAULT uuidv7(),
    starts_at timestamptz NOT NULL
);
```

- **Every connection is in UTC:** your functions, migrations, seeds and jobs, and the backend's, whatever the server's setting or the machine that runs `unobase migrate`. `CAST(now() AS date)` is the day in UTC, and `'2026-12-30 09:00'` in a seed is 9:00 UTC, everywhere.
- **A pool of your own** (an ORM's) isn't Unobase's: give it the same, `connection: { TimeZone: 'UTC' }` in postgres.js.

### 9:00 on the clock

A `timestamptz` keeps the moment, not the hour nor the time zone it came with. To keep what the user chose, 9:00 in Paris whatever happens, use two columns, stored as they are:

```sql
date_time timestamp NOT NULL, -- 2026-12-30 09:00
time_zone text      NOT NULL, -- Europe/Paris
CHECK (isfinite(date_time) AND time_zone ~ '^(UTC|[A-Z][^0-9]*/[^0-9]+)$' AND date_time AT TIME ZONE time_zone IS NOT NULL)
```

```ts
await client.rpc('plan_meeting', { date_time: input.value, time_zone: Temporal.Now.timeZoneId() });
```

- **The moment** is worked out when you need it: `date_time AT TIME ZONE time_zone`. PostgreSQL's own time zones do it: keep PostgreSQL up to date.
- **The `CHECK` wants the name of a place that PostgreSQL knows,** such as `Europe/Paris`, or `UTC`. It reads the sign of `+01:00` the other way round, and `CET` without its summer time: 9:00 would be another moment than in the app. With digits, it reads rules that `Temporal` refuses (`EST5EDT,M3.2.0/2,M11.1.0/2`): the `CHECK` takes none, nor `Etc/GMT-1`.
- **`isfinite(date_time)` rules out `infinity` and `-infinity`.** PostgreSQL skips the time zone lookup for those values, and `Temporal` can't read them.
- **Chrome and Node still use the old name of a few zones** (`Asia/Calcutta`, `Europe/Kiev`), which the `postgres` image refuses: `time zone "Asia/Calcutta" not recognized`. Debian's `tzdata-legacy` package adds them: `unobase up` has it, and [your hosted database](../deploy/hosted-postgres.md#what-the-database-must-offer) may need it.
- **When the clock changes,** an hour comes twice (2:30 in Paris on 25 October 2026), and another never does. The two columns don't say which one it was: PostgreSQL takes the later moment, and so does `Temporal` when you [ask for it](#postgresql-and-temporal). If it matters, keep the moment instead (`timestamptz`).
- **A `timestamp` has no time zone,** which PostgreSQL would drop in silence: `2026-12-30T08:00:00Z`, the same moment, would be kept as 8:00. It is refused.

### A `timestamp` column alone

It forgets the time zone. `unobase migrate` names those without a `time_zone` column in their table, and goes on. To change one, a migration of its own says **the time zone its values are in**, which only you know:

```sql
SET LOCAL TimeZone = 'Europe/Paris'; -- 'UTC' if they are in UTC
ALTER TABLE public.meetings ALTER COLUMN starts_at TYPE timestamptz; -- timestamptz[] for a timestamp[]
```

`now()` wrote them in the time zone of the connection: before Unobase set UTC, the server's (`SHOW TimeZone`), or in a migration, the machine's.

## In the API and Node

A moment is a text with `Z` or an offset, in both directions. The answers are in UTC (`2026-12-30T09:00:00+00:00`).

```ts
await client.rpc('book_meeting', { starts_at: '2026-12-30T09:00' });
// 400 invalid_input: starts_at must be a date and time with its time zone, such as 2026-12-30T09:00Z
```

The same in Node, for a parameter of a query: a text with its time zone, `String(instant)` for a `Temporal.Instant`, or a `Date` that a library gave. In an argument that is `text` or `jsonb`, PostgreSQL doesn't see a date, and neither does Unobase: declare it `timestamptz`.

## PostgreSQL and `Temporal`

Each type of PostgreSQL has its own in `Temporal`, JavaScript's dates. What a query or a function gives is a text, and `from` reads it:

| PostgreSQL | `Temporal` | To read it |
|---|---|---|
| `timestamptz` | `Instant` | `Temporal.Instant.from(row.starts_at)` |
| `timestamp` and a `time_zone` | `ZonedDateTime` | `Temporal.PlainDateTime.from(row.date_time).toZonedDateTime(row.time_zone, { disambiguation: 'later' })` |
| `timestamp` | `PlainDateTime` | `Temporal.PlainDateTime.from(row.date_time)` |
| `date` | `PlainDate` | `Temporal.PlainDate.from(row.born_on)` |
| `time` | `PlainTime` | `Temporal.PlainTime.from(row.opens_at)` |
| `interval` | `Duration` | `Temporal.Duration.from(row.duration)` |

- **`disambiguation: 'later'`** gives the same moment as PostgreSQL's `AT TIME ZONE` when an hour comes twice. Without it, `Temporal` takes the first.
- **To send one:** `client.rpc` takes the value as it is. In a query in Node, its text: `${String(day)}`.
- **A `ZonedDateTime`** goes in a `timestamptz` as its moment, and its time zone is not kept: in Node, `String(startsAt.toInstant())`. To keep it, two arguments, `startsAt.toPlainDateTime()` and `startsAt.timeZoneId`.
- **PostgreSQL counts in microseconds,** `Temporal` in nanoseconds: the last three digits are rounded.
- **A `Duration`** comes back the same length, maybe written another way: `PT90M` as `PT1H30M`, a week as 7 days. A negative one doesn't pass, in either direction: each writes the minus sign its own way.
- **Only in PostgreSQL:** `infinity` and the years BC, which `from` refuses.

## In the app

Use `Temporal`, JavaScript's dates that name their time zone:

```ts
const zone = Temporal.Now.timeZoneId(); // the browser's: Europe/Paris
```

**A form's field** (`<input type="datetime-local">`) gives a date and time without its time zone. Say which: the client sends the moment, in UTC.

```ts
const startsAt = Temporal.PlainDateTime.from(input.value).toZonedDateTime(zone);
await client.rpc('book_meeting', { starts_at: startsAt });
```

An hour that comes twice, when summer time ends, is the first one. To ask the user instead, `{ disambiguation: 'reject' }` throws a `RangeError`.

**To show it:**

```ts
Temporal.Instant.from(meeting.starts_at).toLocaleString(undefined, { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' });
```

**"Today"** is not the same moments for everyone: the app sends its start and its end.

```ts
const today = Temporal.Now.zonedDateTimeISO(zone).startOfDay();
const tomorrow = today.add({ days: 1 }).startOfDay(); // a day has 23 or 25 hours twice a year
await client.rpc('list_meetings', { from_at: today, to_at: tomorrow });
```

```sql
WHERE starts_at >= from_at AND starts_at < to_at
```

**A day without a time** (`date`) is never converted: `Temporal.PlainDate.from(user.born_on).toLocaleString()`, and a `PlainDate` is sent as it is.

> **Not `Date`, which guesses.** `new Date('2026-12-30T09:00')` takes the time zone of the machine, `new Date('2026-12-30')` takes UTC (still the 29th in New York), and 31 February becomes 3 March. `Temporal` asks, or refuses.

- **The client writes them,** in `client.rpc` and in the JSON body of your own routes (`client.post`…). With another one (`fetch`), `startsAt.toInstant().toString()`. Its answers are texts: only your app knows which are dates.
- **Where it is:** Node 26, Chrome and Edge 144, Firefox 139, Safari 27.3 (December 2026). For older browsers, `import 'temporal-polyfill/global'` (the `temporal-polyfill` package) once in the app.
- **In TypeScript,** add `"esnext.temporal"` to `lib` in `tsconfig.json`.
- **Angular's `date` pipe** takes the API's text as it is, and shows it in the browser's time zone.
- **A page rendered on the server** doesn't know the user's time zone: show the date in UTC, as `projects/blog` does, or once the page is in the browser.

## What UTC doesn't do

- **A [schedule](../features/jobs.md#schedules) has no summer time:** `0 8 * * *` is 9:00 in Paris in winter, 10:00 in summer.
- **A meeting keeps its moment, not its hour on the clock:** if a country changes its time zone after it was booked, it shows an hour off there.
