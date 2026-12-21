# Background jobs

> Status: built. Jobs from SQL (in the same transaction as the change), handlers in SQL or in the backend's code, retries, schedules, run by every backend instance.

See also: [realtime.md](realtime.md) · [database-structure.md](../database/database-structure.md) · [configuration.md](../get-started/configuration.md)

Work that shouldn't happen inside the request: sending an email, calling another service, rebuilding a report, nightly cleanup. A job is a **row in PostgreSQL**: no Redis, no queue service, nothing more to deploy.

## Enqueue from SQL

```sql
-- In a function or trigger: runs after the transaction commits, never if it rolls back.
PERFORM ub_jobs.enqueue('send_welcome_email', jsonb_build_object('user_id', new_user.id));

-- Later, deduplicated, or with fewer attempts.
PERFORM ub_jobs.enqueue('rebuild_report', jsonb_build_object('project_id', p_id),
                     run_at => now() + interval '10 minutes',
                     unique_key => 'report:' || p_id,
                     max_attempts => 3);
```

| Argument | Meaning |
|---|---|
| `kind` | Which handler runs it: lowercase letters, digits and `_`, starting with a letter (`^[a-z][a-z0-9_]{0,62}$`) |
| `payload` | JSON, at most 64 KB. Keep it small: ids, not copies of rows |
| `run_at` | Not before this time. Default: now |
| `unique_key` | While a job with this key is pending or running, enqueuing it again does nothing and returns the existing job's id |
| `max_attempts` | Default 5, from 1 to 100 |

`ub_jobs.enqueue` returns the job's id. Request roles can call it (it's `SECURITY DEFINER`, like `ub_realtime.publish`), but can't read or change `ub_jobs.jobs`.

## Who the job runs as

The job **runs as whoever enqueued it**, so row-level security applies as it did in the request:

| Enqueued by | Runs as |
|---|---|
| A logged-in user's request (role `authenticated`) | That user: `SET LOCAL ROLE authenticated`, `ub_auth.user_id()` set |
| A request without login (role `anon`) | `anon` |
| The application account or a migration (no request role): schedules, backend code | The application's own account, without a user ("system") |

A request can never create a system job. If the user is deleted, their pending jobs go with them.

## Handlers

A job's `kind` names its handler. Two kinds of handler:

**SQL**: a function `protected.job_<kind>(payload jsonb)`, in the project's `unobase/db/functions/`. Nothing to write in code. In `protected`, it is never exposed at `/rpc`.

```sql
CREATE OR REPLACE FUNCTION protected.job_rebuild_report(payload jsonb)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    UPDATE protected.reports SET ... WHERE project_id = (payload ->> 'project_id')::uuid;
END
$$;
```

- It runs in one transaction with marking the job done: its changes are kept **exactly once**, or not at all if it fails.
- Raise an exception to fail the attempt (it is retried).

**Code**: in the backend, for what SQL can't do (email, HTTP calls, files). A code handler wins over a SQL one of the same name.

Given to the feature, by kind, in the backend's `mountUnobase` (the demo's: `projects/demo/backend/src/main.ts`):

```ts
features: [
  jobs({
    handlers: {
      announce_order: async (job) => {
        const { id } = job.payload as { id: string };
        const [order] = await job.db((sql) => sql`SELECT total FROM protected.orders WHERE id = ${id} AND user_id = ub_auth.user_id()`); // run as the job's user
        await fetch('https://hooks.example.com/orders', { method: 'POST', body: JSON.stringify(order) });
      },
    },
  }),
],
```

- A kind is lowercase letters, digits and `_`, starting with a letter: another is refused when the feature is made, before the backend starts. One handler a kind: a kind another feature handles (`send_email`, the email feature's) is refused at startup.

- `job`: `id`, `kind`, `payload` (parsed JSON), `userId` (or null), `runAs` (`user`, `anon` or `system`), `attempt` (from 1), `maxAttempts`.
- `job.db(work)` runs SQL as the job's identity, in a transaction.
- `backend`, the handler's second argument: what the features made (`backend.storage`, `backend.realtime`…), for a handler that needs another feature's part: `async (job, backend) => { … }`.
- Code handlers run **at least once**: a crash after the email is sent but before the job is marked done sends it again. Make them safe to repeat where it matters.
- Throw to fail the attempt.

## Retries and failures

- A failed attempt is retried after **5 s, 10 s, 20 s, 40 s…** (doubling, at most 1 hour), until `max_attempts`. Then the job is `failed` and kept, with its last error, for inspection.
- **Lease:** a running job belongs to its instance for 5 minutes. If the instance crashes, or a job takes longer, another instance takes it again (counting an attempt).
- A job no instance can handle (no code handler, no SQL function) **waits**: during a rolling deploy, the new instances take the new kinds.

Look at the queue (as the owner or application account):

```sql
SELECT id, kind, status, attempts, last_error, run_at FROM ub_jobs.jobs WHERE status IN ('pending', 'failed') ORDER BY id;
-- Retry a failed job:
UPDATE ub_jobs.jobs SET status = 'pending', attempts = 0, run_at = now() WHERE id = 42;
```

## Schedules

Declared in SQL, typically in a repeatable script (`unobase/db/functions/`), so they're versioned with the code:

```sql
SELECT ub_jobs.schedule('nightly_cleanup', '0 3 * * *', 'delete_old_drafts');
SELECT ub_jobs.schedule('report_refresh', '*/15 * * * *', 'rebuild_report', '{"all": true}');
SELECT ub_jobs.unschedule('report_refresh'); -- removing the line doesn't remove the schedule
```

- **Cron in UTC**, 5 fields: minute, hour, day of month, month, day of week (0 or 7 = Sunday). `*`, lists `1,15`, ranges `1-5`, steps `*/10`, `8-18/2`; also `@hourly`, `@daily`, `@weekly`, `@monthly`, `@yearly`. As in cron, when both day fields are restricted a day matching either runs.
- Each run is one job, run as system, on whichever instance takes it. Instances never create the same run twice.
- **No overlap:** while the previous run is still pending or running, the next is skipped.
- **No catch-up:** after a downtime, a missed schedule runs once, then follows its cron again.
- Running `ub_jobs.schedule` again with the same cron keeps the next run time; a new cron starts from now.

## Configuration

| Setting | Meaning | Default |
|---|---|---|
| `jobs.concurrency` | Jobs one instance runs at the same time. `0`: this instance runs no jobs and no schedules (for example an API-only instance) | `2` |
| `jobs.retention-days` | Done and failed jobs are deleted after this many days | `7` |

## How it works

- **Tables:** `ub_jobs.jobs` and `ub_jobs.schedules` (framework migration `V7__create_jobs.sql`); functions in `R__2_016_jobs.sql` and `R__2_017_jobs_schedules.sql`, in `framework/packages/core/sql/`. The `ub_jobs` schema is reserved to the application, like `ub_auth`, `ub_storage` and `ub_realtime`.
- **The backend stays thin:** claiming, finishing, retrying, schedules and cleanup are SQL functions (`ub_jobs.claim`, `ub_jobs.finish`, `ub_jobs.fail`, `ub_jobs.enqueue_due`, `ub_jobs.cleanup`), called by `jobs/worker.ts`.
- **Claiming:** `FOR UPDATE SKIP LOCKED`: instances never take the same job.
- **Waking:** `ub_jobs.enqueue` sends `NOTIFY unobase_jobs` at commit; every instance listens, and also checks once a second (for later `run_at`s and retries), and every 5 seconds for due schedules.
- **Stopping:** an instance stops taking jobs, and waits up to 10 seconds for running ones; jobs still running then are taken again by another instance when their lease ends.

## Kinds reserved by the framework

- `send_email`: the emails of `ub_email.send()` ([email.md](email.md)), sent by a handler built into the backend. Don't register another handler for it.

## In the demo

- Creating a project enqueues three jobs (`R__2_080_project_jobs.sql`):
  - `summarize_project`, a **SQL handler**: fills the project's `summary`, as its owner.
  - `announce_project`, a **code handler** in both demo backends: reads the project as its owner and logs `Demo: project "<name>" created`.
  - `send_email`: an email to the owner, from `ub_email.send_to_user` ([email.md](email.md)).
- A schedule, `demo_nightly`, runs `count_users` at 03:00 UTC, as system (logs how many users exist).

## Tests

- **Integration (real PostgreSQL):** `framework/packages/jobs/test/jobs-sql.it.ts` (enqueue and identities, unique keys, claim, retries, lease, schedules and cron, cleanup, permissions) and `jobs.it.ts` (the worker: SQL and code handlers, as the job's user, retries, waiting kinds, concurrency, two instances on one queue).
- **E2E:** `tests/api/jobs.spec.ts`: a project created through the API gets its summary from the SQL handler; CI checks the code handler's log line.
