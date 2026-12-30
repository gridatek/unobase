# Dates and time zones

**One rule: everything is in UTC, in the database, in your server and in the API. The app converts, before it sends and when it shows:** only the app knows where its user is.

| Where | What you write |
|---|---|
| Database | `timestamptz` for a moment, `date` for a day without a time (a birthday). Never `timestamp` |
| API and Node | A moment always has its time zone: `2026-12-30T09:00:00Z`. Without one, it is refused |
| App | `toISOString()` to send, the browser's own format to show |

## In the database

```sql
CREATE TABLE public.meetings (
    id        uuid        PRIMARY KEY DEFAULT uuidv7(),
    starts_at timestamptz NOT NULL
);
```

- **Every connection is in UTC:** your functions, migrations, seeds and jobs, and the backend's, whatever the server's setting or the machine that runs `unobase migrate`. `CAST(now() AS date)` is the day in UTC, and `'2026-12-30 09:00'` in a seed is 9:00 UTC, everywhere.
- **`timestamp` forgets the time zone:** `10:00+01:00` is kept as `10:00`. `unobase migrate` names such columns, and goes on. To change one, when what it has is in UTC:

  ```sql
  ALTER TABLE public.meetings ALTER COLUMN starts_at TYPE timestamptz USING starts_at AT TIME ZONE 'UTC';
  ```

- **A pool of your own** (an ORM's) isn't Unobase's: give it the same, `connection: { TimeZone: 'UTC' }` in postgres.js.

## In the API and Node

A moment is a text with `Z` or an offset, in both directions. The answers are in UTC (`2026-12-30T09:00:00+00:00`).

```ts
await client.rpc('book_meeting', { starts_at: '2026-12-30T09:00' });
// 400 invalid_input: starts_at must be a date and time with its time zone, such as 2026-12-30T09:00Z
```

The same in Node, for a parameter of a query: a text with its time zone, or a `Date`. In an argument that is `text` or `jsonb`, PostgreSQL doesn't see a date, and neither does Unobase: declare it `timestamptz`.

## In the app

**A form's field** gives a date and time without its time zone. JavaScript reads it as the user's, and `toISOString()` writes it in UTC:

```ts
await client.rpc('book_meeting', { starts_at: new Date(input.value).toISOString() }); // <input type="datetime-local">
```

**To show it,** the browser's format is in the user's time zone, as is Angular's `date` pipe:

```ts
new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(meeting.starts_at));
```

**"Today"** is not the same moments for everyone: the app sends its start and its end.

```ts
const from = new Date();
from.setHours(0, 0, 0, 0);
const to = new Date(from);
to.setDate(to.getDate() + 1); // 23 or 25 hours later, on two days of the year
await client.rpc('list_meetings', { from_at: from.toISOString(), to_at: to.toISOString() });
```

```sql
WHERE starts_at >= from_at AND starts_at < to_at
```

- **A day without a time** (`date`) is never converted. `new Date('2026-12-30')` is midnight in UTC, still the 29th in New York: show it with `timeZone: 'UTC'`.
- **A page rendered on the server** doesn't know the user's time zone: show the date in UTC, as `projects/blog` does, or once the page is in the browser.

## What UTC doesn't do

- **A [schedule](../features/jobs.md#schedules) has no summer time:** `0 8 * * *` is 9:00 in Paris in winter, 10:00 in summer.
- **A meeting keeps its moment, not its hour on the clock:** if a country changes its time zone after it was booked, it shows an hour off there.
