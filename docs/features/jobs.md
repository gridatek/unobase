# Background jobs

> Status: built. Jobs from SQL (in the same transaction as the change), handlers in SQL or in the backend's code, retries, schedules, run by every backend instance.

See also: [realtime.md](realtime.md) · [database-structure.md](../database/database-structure.md) · [configuration.md](../get-started/configuration.md)

Work that shouldn't happen inside the request: sending an email, calling another service, rebuilding a report, nightly cleanup. A job is a **row in PostgreSQL**: no Redis, no queue service, nothing more to deploy.

## Enqueue from SQL

```sql
-- In a function or trigger: runs after the transaction commits, never if it rolls back.
PERFORM ub.enqueue_job('send_welcome_email', jsonb_build_object('user_id', new_user.id));

-- Later, deduplicated, or with fewer attempts.
PERFORM ub.enqueue_job('rebuild_report', jsonb_build_object('project_id', p_id),
                     run_at => now() + interval '10 minutes',
                     unique_key => 'report:' || p_id,
                     max_attempts => 3);
```

| Argument | Meaning |
|---|---|
| `kind` | Which handler runs it: at most 59 lowercase letters, digits and `_`, starting with a letter (its SQL handler's name, `job_<kind>`, has PostgreSQL's 63 at most) |
| `payload` | JSON, at most 64 KB. Keep it small: ids, not copies of rows |
| `run_at` | Not before this time. Default: now |
| `unique_key` | One job waits per key. Enqueuing it again returns the waiting job's id and can make it urgent ([more](#one-job-per-key)) |
| `max_attempts` | Default 5 (tried for about 75 seconds), from 1 to 100 |
| `urgent` | `true`: it goes before the jobs that aren't ([what goes first](#what-goes-first)). Default: `false` |

`ub.enqueue_job` returns the job's id. Requests can call it (it's `SECURITY DEFINER`, like `ub.publish`), but can't read or change `ub.jobs`.

### Enqueue from Node

```ts
await ub.enqueueJob('send_welcome_email', { user_id: user.id });

await ub.enqueueJob('rebuild_report', { project_id: id }, {
  runAt: new Date(Date.now() + 10 * 60_000),
  uniqueKey: `report:${id}`,
  maxAttempts: 3,
});

await ub.enqueueJob('send_code', { user_id: user.id }, { urgent: true });
```

The same function, with the same rules. Inside a `ub.db.transaction`, the job is kept with the change, or not at all ([`ub` in Node](../get-started/backend.md#ub-in-node)).

### One job per key

With a `unique_key`, a report changed ten times is rebuilt once, and always with the last change:

- **While a job with the key waits,** no other is enqueued. Passing `urgent => true` makes the waiting job urgent. It keeps its original payload and start time. The waiting job can't start before your transaction ends, so it sees your change. Another transaction that enqueues the same key waits for yours too: keep them short.
- **While one runs,** another is enqueued: the running one may have read its data before your change. It starts when the first is finished, never beside it.
- **If the running one fails** and another waits, it isn't retried: the newer one runs instead.

### What goes first

1. **The urgent jobs:** those someone waits for. The [accounts' emails](../auth/authentication.md) are urgent (a login code, a new password), and so are yours with `urgent => true`. Keep it for these: when everything is urgent, nothing is.
2. **Then the kinds take turns.** Ten thousand notifications don't hold up a report: when a place is free, it goes to the kind that has the fewest jobs running. When only one kind waits, it has every place.
3. **Of a kind,** the oldest.

Going first doesn't stop what runs: when every place has a long job, an urgent one waits until one ends. Raise `jobs.concurrency` if you have many of those.

## Who the job runs as

The job **runs as whoever enqueued it**, so row-level security applies to the same user:

| Enqueued by | Runs as |
|---|---|
| A logged-in user's request | That user: `ub.user_id()` gives their id |
| A request without login | An anonymous visitor: `ub.user_id()` is null |
| The application account or a migration (outside a request): schedules, backend code | The application's own account, without a user ("system") |

A request can never create a system job. If the user is deleted, their pending jobs go with them.

**Only the user is kept, not their session:** in a job, [`ub.two_factor()`](../auth/two-factor.md#requiring-it) is false, and in external mode the token's roles aren't there ([external-auth.md](../auth/external-auth.md)). Check them in the function that enqueues the job.

## Handlers

A job's `kind` names its handler. Two kinds of handler:

**SQL**: a function `ub.job_<kind>(payload jsonb)`, in the project's `unobase/db/functions/`. Nothing to write in code. In `ub`, it is never exposed at `/api/rpc`.

```sql
CREATE OR REPLACE FUNCTION ub.job_rebuild_report(payload jsonb)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    UPDATE public.reports SET ... WHERE project_id = (payload ->> 'project_id')::uuid;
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
      announce_order: async (job, ub) => {
        const { id } = job.payload as { id: string };
        const [order] = await ub.db.transaction((sql) => sql`SELECT total FROM public.orders WHERE id = ${id} AND user_id = ub.user_id()`); // run as the job's user
        await fetch('https://hooks.example.com/orders', { method: 'POST', body: JSON.stringify(order), signal: job.signal });
      },
    },
  }),
],
```

- A kind that `ub.enqueue_job` would refuse is refused when the feature is made, before the backend starts. One handler a kind: a kind another feature handles (`send_email`, the email feature's) is refused at startup.

- `job`: `id`, `kind`, `payload` (parsed JSON: a number past 2^53 is rounded, so send it as text; a SQL handler gets it exact), `userId` (or null), `runAs` (`user`, `anonymous` or `system`), `attempt` (from 1), `maxAttempts`, `signal` ([its time limit](#time-limit)).
- `ub`, the handler's second argument, is [your backend's](../get-started/backend.md#ub-in-node), and runs as who the job runs as: `ub.db.transaction(work)`, `ub.sendEmail(…)`, `ub.enqueueJob(…)`. It also has what the features made (`ub.storage`, `ub.realtime`…). A job has no session: `ub.getCurrentUser()` throws, its user is `job.userId`.
- Code handlers run **at least once**: a crash after the email is sent but before the job is marked done sends it again. Make them safe to repeat where it matters.
- Throw to fail the attempt (it is retried). When another one can't work either, throw `NoRetry`, from `@unobase/jobs`: `throw new NoRetry('no such customer')`. The job is `failed` at once.

### Time limit

An attempt may take `jobs.timeout-seconds`: 900 in a new project, 15 minutes. Past it, the attempt has failed (`Stopped after 900 s, its time limit`), it is retried as any other, and its place goes to the next job.

- **A SQL handler** is stopped, and changed nothing.
- **A code handler:** its `ub.db.transaction` in progress is undone, and it can't start another one. JavaScript can't stop the rest: give `job.signal` to what it calls, `fetch(url, { signal: job.signal })` or `ub.db.asSystem(work, { signal: job.signal })`. Without it, the call goes on, maybe while the next attempt runs.
- The limit is the same for every kind. Cut a longer job into several, or raise the setting.

## Retries and failures

- A failed attempt is retried after **5 s, 10 s, 20 s, 40 s…** (doubling, at most 1 hour), until `max_attempts`. Then the job is `failed` and kept, with its last error, for inspection.
- **Lease:** a running job belongs to its instance, which says so again while it runs. If the instance crashes, another takes the job again after 5 minutes at most (counting an attempt). It says so on a connection of its own, so a job keeps its lease when the handlers and the requests hold the whole pool.
- **A former attempt changes nothing:** an instance thought to be gone, which finishes a job that was taken or run again since, can't mark it done or failed. A SQL handler's changes are then undone.
- A job no instance can handle (no code handler, no SQL function) **waits**: during a rolling deploy, the new instances take the new kinds. After a minute, an instance without a handler says it in its log, once per kind: `Unobase: jobs of kind send_welcom wait: this instance has no handler for them`.

To be told when jobs fail or pile up: [OpenTelemetry](../deploy/opentelemetry.md#three-alerts-to-start-with).

An app's admins see the queue, and run the failed jobs again, one or all, by the [admin's routes](admin.md#the-admin-api). In SQL (as the owner or application account):

```sql
SELECT id, kind, status, attempts, last_error, run_at FROM ub.jobs WHERE status IN ('pending', 'failed') ORDER BY id;
-- Retry a failed job:
UPDATE ub.jobs SET status = 'pending', attempts = 0, run_at = now() WHERE id = 42;
```

## Schedules

Declared in SQL, typically in a repeatable script (`unobase/db/functions/`), so they're versioned with the code:

```sql
SELECT ub.schedule_job('nightly_cleanup', '0 3 * * *', 'delete_old_drafts');
SELECT ub.schedule_job('report_refresh', '*/15 * * * *', 'rebuild_report', '{"all": true}');
SELECT ub.unschedule_job('report_refresh'); -- removing the line doesn't remove the schedule
```

In Node, `await ub.scheduleJob('nightly_cleanup', '0 3 * * *', 'delete_old_drafts')` and `await ub.unscheduleJob('report_refresh')`, at startup for example: they run as the application, wherever they are called.

- **Cron in UTC** ([as everything](../database/dates.md)), 5 fields: minute, hour, day of month, month, day of week (0 or 7 = Sunday). `*`, lists `1,15`, ranges `1-5`, steps `*/10`, `8-18/2`; also `@hourly`, `@daily`, `@weekly`, `@monthly`, `@yearly`. As in cron, when both day fields are restricted a day matching either runs; when one starts with `*` (`*/2` too), a day must match both.
- **The kind and the payload** have the same rules as `ub.enqueue_job`'s, and a cron that never comes (`0 0 31 2 *`) is refused: said when the schedule is declared.
- Each run is one job, run as system, on whichever instance takes it. Instances never create the same run twice.
- **No overlap:** while the previous run is still pending or running, the next is skipped.
- **No catch-up:** after a downtime, a missed schedule runs once, then follows its cron again.
- Running `ub.schedule_job` again with the same cron keeps the next run time; a new cron starts from now.

## Configuration

| Setting | Meaning | `unobase init` writes |
|---|---|---|
| `jobs.concurrency` | Jobs one instance runs at the same time. `0`: this instance runs no jobs and no schedules (for example an API-only instance) | `2` |
| `jobs.timeout-seconds` | How long an attempt may take, from 1 second to a day ([time limit](#time-limit)) | `900` |
| `jobs.retention-days` | Done and failed jobs are deleted after this many days | `7` |

## How it works

- **Tables:** `ub.jobs` and `ub.schedules` (framework migrations `V6__create_jobs.sql` and `V19__urgent_jobs.sql`); functions in `R__2_016_jobs.sql` and `R__2_017_jobs_schedules.sql`, in `framework/packages/core/sql/`. Requests have no rights on them, as on every table of `ub`.
- **The backend stays thin:** claiming, finishing, retrying, schedules and cleanup are SQL functions (`ub.claim_jobs`, `ub.extend_jobs`, `ub.finish_job`, `ub.fail_job`, `ub.enqueue_due_jobs`, `ub.unhandled_kinds`, `ub.cleanup_jobs`), called by `framework/packages/jobs/src/worker.ts`.
- **Claiming:** one job after the other, by an index in the order they go: as fast with 100,000 waiting as with ten. `FOR UPDATE SKIP LOCKED`: instances never take the same job, and one that is locked doesn't hold up the others. Each claim is counted in `ub.jobs.claims`, never reset: whoever has the last one has the job. `attempts` starts again when a failed job is run again.
- **Waking:** `ub.enqueue_job` sends `NOTIFY unobase_jobs` at commit; every instance listens, and also checks once a second (for later `run_at`s and retries), and every 5 seconds for due schedules. Old finished jobs are deleted when an instance starts, then every hour.
- **Stopping:** an instance stops taking jobs, and waits up to 10 seconds for running ones; jobs still running then are taken again by another instance when their lease ends.

## Kinds reserved by the framework

- `send_email`: the emails of `ub.send_email()` ([email.md](email.md)), sent by a handler built into the backend. Don't register another handler for it.
- `send_push`: the notifications of `ub.send_push()` ([push.md](push.md)), one job for each device, the same way.

## In the demo

- Creating a project enqueues three jobs (`R__2_080_project_jobs.sql`):
  - `summarize_project`, a **SQL handler**: fills the project's `summary`, as its owner.
  - `announce_project`, a **code handler** in the demo's backend: reads the project as its owner and logs `Demo: project "<name>" created`.
  - `send_email`: an email to the owner, from `ub.send_email_to_user` ([email.md](email.md)).
- A schedule, `demo_nightly`, runs `count_users` at 03:00 UTC, as system (logs how many users exist).

## Tests

- **Integration (real PostgreSQL):** `framework/packages/jobs/test/jobs-sql.it.ts` (enqueue and identities, unique keys, claim, retries, lease, schedules and cron, cleanup, permissions) and `jobs.it.ts` (the worker: SQL and code handlers, as the job's user, retries, `NoRetry`, waiting kinds, jobs longer than the lease, concurrency, two instances on one queue, stopping, cleanup).
- **E2E:** `tests/api/jobs.spec.ts`: a project created through the API gets its summary from the SQL handler; CI checks the code handler's log line.
