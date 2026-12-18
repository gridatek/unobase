/**
 * The background jobs SQL (docs/features/jobs.md), on PostgreSQL migrated by Flyway with the demo's db/ folder: enqueue and who
 * jobs run as, unique keys, claim, finish and retries, leases, cron and schedules, cleanup, permissions. The backends'
 * workers are tested in jobs.it.ts. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';

import { type Database, startDatabase } from '@unobase/testing';

import { type Db, dbFor } from '../../core/src/db.ts';

let database: Database;
let db: Db;

before(async () => {
  database = await startDatabase();
  db = dbFor(database.app);
});

after(async () => {
  await database?.stop();
});

beforeEach(async () => {
  // Each test starts with an empty queue: claims see only its own jobs.
  await database.owner`DELETE FROM ub_jobs.jobs`;
  await database.owner`DELETE FROM ub_jobs.schedules`;
});

interface JobRow {
  id: string;
  kind: string;
  payload: Record<string, unknown>;
  run_as: string;
  user_id: string | null;
  status: string;
  attempts: number;
  max_attempts: number;
  run_at: Temporal.Instant;
  last_error: string | null;
}

async function newUser(): Promise<string> {
  const id = randomUUID();
  await database.owner`INSERT INTO ub_auth.users (id, email) VALUES (${id}, ${`${id}@example.com`})`;
  return id;
}

async function jobs(): Promise<JobRow[]> {
  return [...(await database.owner<JobRow[]>`SELECT * FROM ub_jobs.jobs ORDER BY id`)];
}

const enqueueAs = (user: string | null, kind: string, payload: object = {}) =>
  db.asUser(
    user,
    async (sql) =>
      (await sql<{ id: string }[]>`SELECT ub_jobs.enqueue(${kind}, ${sql.json(payload as never)}) AS id`)[0]!.id,
  );

const claim = (kinds: string[], howMany = 10, lease = 300) =>
  db.asSystem(async (sql) => [
    ...(await sql<JobRow[]>`SELECT * FROM ub_jobs.claim(${kinds}, ${howMany}, ${lease}) ORDER BY id`),
  ]);

const nextRun = async (cron: string, after: string) =>
  (
    await database.owner<{ t: Temporal.Instant }[]>`SELECT ub_jobs.next_run(${cron}, ${after}::timestamptz) AS t`
  )[0]!.t.toString({ smallestUnit: 'millisecond' });

test('a job runs as whoever enqueued it: the user, anon, or system', async () => {
  const user = await newUser();
  await enqueueAs(user, 'a_user_job', { n: 1 });
  await enqueueAs(null, 'an_anon_job');
  await db.asSystem((sql) => sql`SELECT ub_jobs.enqueue('a_system_job')`);

  const rows = await jobs();
  assert.deepEqual(
    rows.map((j) => [j.kind, j.run_as, j.user_id, j.status, j.attempts]),
    [
      ['a_user_job', 'user', user, 'pending', 0],
      ['an_anon_job', 'anon', null, 'pending', 0],
      ['a_system_job', 'system', null, 'pending', 0],
    ],
  );
  assert.deepEqual(rows[0]!.payload, { n: 1 });
});

test('enqueued with the change: nothing if it rolls back, and a NOTIFY after the commit', async () => {
  const woken: string[] = [];
  const listener = await database.app.listen('unobase_jobs', (payload) => woken.push(payload));
  try {
    await assert.rejects(
      db.asSystem(async (sql) => {
        await sql`SELECT ub_jobs.enqueue('rolled_back')`;
        throw new Error('rollback');
      }),
      /rollback/,
    );
    assert.deepEqual(await jobs(), []);

    await db.asSystem((sql) => sql`SELECT ub_jobs.enqueue('committed')`);
    for (let i = 0; i < 50 && woken.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(woken, ['']);
  } finally {
    await listener.unlisten();
  }
});

test("creating a demo project enqueues its three jobs, as the project's owner", async () => {
  const user = await newUser();
  const [project] = await db.asUser(user, (sql) => sql<{ id: string }[]>`SELECT * FROM public.create_project('Jobs')`);
  assert.deepEqual(
    (await jobs()).map((j) => [j.kind, j.run_as, j.user_id, j.payload]),
    [
      ['summarize_project', 'user', user, { id: project!.id }],
      ['announce_project', 'user', user, { id: project!.id }],
      [
        'send_email',
        'user',
        user,
        {
          to: `${user}@example.com`,
          subject: 'Your project "Jobs" is ready',
          text: 'Hello,\n\nYour project "Jobs" was created.\n\n- The Unobase demo',
        },
      ],
    ],
  );
});

test('a unique key enqueues once while the job is pending or running, then again', async () => {
  const enqueue = () =>
    db.asSystem(
      async (sql) =>
        (await sql<{ id: string }[]>`SELECT ub_jobs.enqueue('report', unique_key => 'report:1') AS id`)[0]!.id,
    );
  const first = await enqueue();
  assert.equal(await enqueue(), first);
  await claim(['report']);
  assert.equal(await enqueue(), first, 'running: still the same job');
  await db.asSystem((sql) => sql`SELECT ub_jobs.finish(${first}, 1)`);
  assert.notEqual(await enqueue(), first, 'done: a new job');
});

test('enqueue refuses invalid kinds, payloads and max_attempts', async () => {
  const refuse = (call: string, message: RegExp) =>
    assert.rejects(
      db.asSystem((sql) => sql.unsafe(`SELECT ${call}`)),
      message,
    );
  await refuse(`ub_jobs.enqueue('Bad-Kind')`, /Invalid job kind/);
  await refuse(`ub_jobs.enqueue('x', jsonb_build_object('a', repeat('x', 70000)))`, /at most 64 KB/);
  await refuse(`ub_jobs.enqueue('x', max_attempts => 0)`, /max_attempts must be from 1 to 100/);
  assert.deepEqual(await jobs(), []);
});

test('request roles can enqueue, but not read the queue, claim, or schedule', async () => {
  const user = await newUser();
  for (const who of [user, null]) {
    await assert.rejects(
      db.asUser(who, (sql) => sql`SELECT * FROM ub_jobs.jobs`),
      /permission denied/,
    );
    await assert.rejects(
      db.asUser(who, (sql) => sql`SELECT * FROM ub_jobs.claim('{x}', 1)`),
      /permission denied/,
    );
    await assert.rejects(
      db.asUser(who, (sql) => sql`SELECT ub_jobs.schedule('evil', '* * * * *', 'x')`),
      /permission denied/,
    );
  }
});

test('claim takes due jobs of the given kinds or with a SQL handler, oldest first, each once', async () => {
  await db.asSystem(async (sql) => {
    await sql`SELECT ub_jobs.enqueue('mine', '{"n": 1}')`;
    await sql`SELECT ub_jobs.enqueue('not_mine')`; // no code handler here, no SQL handler: waits
    await sql`SELECT ub_jobs.enqueue('summarize_project', '{}')`; // protected.job_summarize_project exists
    await sql`SELECT ub_jobs.enqueue('mine', '{"n": 2}', run_at => now() + interval '1 hour')`; // not due
    await sql`SELECT ub_jobs.enqueue('mine', '{"n": 3}')`;
  });

  const claimed = await claim(['mine'], 2);
  assert.deepEqual(
    claimed.map((j) => [j.kind, j.payload, j.status, j.attempts]),
    [
      ['mine', { n: 1 }, 'running', 1],
      ['summarize_project', {}, 'running', 1],
    ],
  );
  assert.deepEqual(
    (await claim(['mine'])).map((j) => j.payload),
    [{ n: 3 }],
  );
  assert.deepEqual(await claim(['mine']), [], 'nothing else is due');
});

test('two instances claiming at once never take the same job', async () => {
  await db.asSystem(
    (sql) => sql`SELECT ub_jobs.enqueue('mine', jsonb_build_object('n', n)) FROM generate_series(1, 20) n`,
  );
  const results = await Promise.all(Array.from({ length: 4 }, () => claim(['mine'], 3)));
  const ids = results.flat().map((j) => j.id);
  assert.equal(ids.length, 12);
  assert.equal(new Set(ids).size, 12);
});

test('a failed attempt is retried later with backoff, then fails for good after max_attempts', async () => {
  const id = await db.asSystem(
    async (sql) => (await sql<{ id: string }[]>`SELECT ub_jobs.enqueue('flaky', max_attempts => 2) AS id`)[0]!.id,
  );
  await claim(['flaky']);
  const fail = (attempt: number) =>
    db.asSystem(
      async (sql) => (await sql<{ s: string | null }[]>`SELECT ub_jobs.fail(${id}, ${attempt}, 'boom') AS s`)[0]!.s,
    );

  assert.equal(await fail(1), 'pending');
  let [job] = await jobs();
  const delay = (job!.run_at.epochMilliseconds - Date.now()) / 1000;
  assert.ok(delay > 3 && delay <= 5.5, `retried in about 5 s, got ${delay}`);
  assert.equal(job!.last_error, 'boom');
  assert.deepEqual(await claim(['flaky']), [], 'not before its retry time');

  await database.owner`UPDATE ub_jobs.jobs SET run_at = now()`;
  assert.equal((await claim(['flaky']))[0]!.attempts, 2);
  assert.equal(await fail(1), null, 'an older attempt changes nothing');
  assert.equal(await fail(2), 'failed');
  [job] = await jobs();
  assert.equal(job!.status, 'failed');
  assert.deepEqual(await claim(['flaky']), []);
});

test('a job whose lease ended is taken again, or failed when no attempt is left', async () => {
  await db.asSystem(async (sql) => {
    await sql`SELECT ub_jobs.enqueue('lost', '{"n": 1}')`;
    await sql`SELECT ub_jobs.enqueue('lost', '{"n": 2}', max_attempts => 1)`;
  });
  assert.equal((await claim(['lost'])).length, 2);
  await database.owner`UPDATE ub_jobs.jobs SET locked_until = now() - interval '1 second'`;

  const again = await claim(['lost']);
  assert.deepEqual(
    again.map((j) => [j.payload, j.attempts]),
    [[{ n: 1 }, 2]],
  );
  const lost = (await jobs()).find((j) => (j.payload as { n: number }).n === 2)!;
  assert.equal(lost.status, 'failed');
  assert.match(lost.last_error!, /lease ended/);

  // The first attempt's instance comes back: too late.
  const [first] = await jobs();
  assert.equal(
    (await db.asSystem((sql) => sql<{ ok: boolean }[]>`SELECT ub_jobs.finish(${first!.id}, 1) AS ok`))[0]!.ok,
    false,
  );
});

test('cron: the next run time, in UTC', async () => {
  const from = '2026-12-05T10:17:30Z'; // a Saturday
  assert.equal(await nextRun('* * * * *', from), '2026-12-05T10:18:00.000Z');
  assert.equal(await nextRun('*/15 * * * *', from), '2026-12-05T10:30:00.000Z');
  assert.equal(await nextRun('0 3 * * *', from), '2026-12-06T03:00:00.000Z');
  assert.equal(await nextRun('30 9 * * 1-5', from), '2026-12-07T09:30:00.000Z', 'Monday');
  assert.equal(await nextRun('0 0 * * 7', from), '2026-12-06T00:00:00.000Z', '7 is Sunday');
  assert.equal(await nextRun('0 0 1 * *', from), '2027-01-01T00:00:00.000Z');
  assert.equal(await nextRun('0 0 29 2 *', from), '2028-02-29T00:00:00.000Z');
  assert.equal(await nextRun('0 12 15 * 1', from), '2026-12-07T12:00:00.000Z', 'day 15 or a Monday');
  assert.equal(await nextRun('5,10 8-18/5 * * *', from), '2026-12-05T13:05:00.000Z');
  assert.equal(await nextRun('@hourly', from), '2026-12-05T11:00:00.000Z');
  assert.equal(await nextRun('@weekly', from), '2026-12-06T00:00:00.000Z');
  assert.equal(await nextRun('17 10 * * *', '2026-12-05T10:17:00Z'), '2026-12-06T10:17:00.000Z', 'after, excluded');

  for (const bad of ['* * * *', '60 * * * *', '* * * * 8', 'a * * * *', '5-1 * * * *', '*/0 * * * *', '']) {
    await assert.rejects(nextRun(bad, from), /Invalid cron/, bad);
  }
  await assert.rejects(nextRun('0 0 31 2 *', from), /never matches/);
});

test('schedules: one job per due run, as system, no overlap, then the next run time', async () => {
  const next = (
    await database.owner<{ t: Temporal.Instant }[]>`SELECT ub_jobs.schedule('every_minute', '* * * * *', 'tick', '{"a": 1}') AS t`
  )[0]!.t;
  assert.ok(next.epochMilliseconds > Date.now() && next.epochMilliseconds <= Date.now() + 60_000);
  const enqueueDue = () =>
    db.asSystem(async (sql) => (await sql<{ n: number }[]>`SELECT ub_jobs.enqueue_due() AS n`)[0]!.n);

  assert.equal(await enqueueDue(), 0, 'not due yet');
  await database.owner`UPDATE ub_jobs.schedules SET next_run_at = now() - interval '1 second'`;
  assert.equal(await enqueueDue(), 1);
  assert.deepEqual(
    (await jobs()).map((j) => [j.kind, j.run_as, j.payload]),
    [['tick', 'system', { a: 1 }]],
  );
  const [schedule] = await database.owner<{ next_run_at: Temporal.Instant; last_run_at: Temporal.Instant }[]>`SELECT * FROM ub_jobs.schedules`;
  assert.ok(schedule!.next_run_at.epochMilliseconds > Date.now());
  assert.ok(schedule!.last_run_at);

  // Due again while the previous run is still pending: skipped.
  await database.owner`UPDATE ub_jobs.schedules SET next_run_at = now() - interval '1 second'`;
  assert.equal(await enqueueDue(), 0);
  assert.equal((await jobs()).length, 1);
  // Several instances at once: one run.
  await database.owner`DELETE FROM ub_jobs.jobs`;
  await database.owner`UPDATE ub_jobs.schedules SET next_run_at = now() - interval '1 second'`;
  const created = await Promise.all([enqueueDue(), enqueueDue(), enqueueDue()]);
  assert.equal(
    created.reduce((a, b) => a + b, 0),
    1,
  );
});

test('declaring a schedule again keeps its next run time, unless its cron changed', async () => {
  const schedule = (cron: string) =>
    database.owner<{ t: Temporal.Instant }[]>`SELECT ub_jobs.schedule('daily', ${cron}, 'tick') AS t`.then((r) => r[0]!.t);
  await schedule('0 3 * * *');
  await database.owner`UPDATE ub_jobs.schedules SET next_run_at = '2030-01-01T03:00:00Z'`;
  assert.equal((await schedule('0 3 * * *')).toString({ smallestUnit: 'millisecond' }), '2030-01-01T03:00:00.000Z');
  assert.notEqual((await schedule('0 4 * * *')).toString({ smallestUnit: 'millisecond' }), '2030-01-01T03:00:00.000Z');
  await assert.rejects(schedule('nope'), /Invalid cron/);

  const unschedule = () =>
    database.owner<{ ok: boolean }[]>`SELECT ub_jobs.unschedule('daily') AS ok`.then((r) => r[0]!.ok);
  assert.equal(await unschedule(), true);
  assert.equal(await unschedule(), false);
});

test('the demo declares its nightly schedule', async () => {
  // beforeEach emptied the table: run the declaration again, as a migration would.
  await database.owner`SELECT ub_jobs.schedule('demo_nightly', '0 3 * * *', 'count_users')`;
  const [row] = await database.owner<{ kind: string; next_run_at: Temporal.Instant }[]>`SELECT * FROM ub_jobs.schedules`;
  assert.equal(row!.kind, 'count_users');
  assert.equal(row!.next_run_at.toZonedDateTimeISO('UTC').hour, 3);
});

test('cleanup deletes finished jobs older than the retention, and only those', async () => {
  await db.asSystem(async (sql) => {
    for (const kind of ['old_done', 'old_failed', 'new_done', 'pending']) await sql`SELECT ub_jobs.enqueue(${kind})`;
  });
  await database.owner`UPDATE ub_jobs.jobs SET status = 'done', finished_at = now() - interval '8 days' WHERE kind = 'old_done'`;
  await database.owner`UPDATE ub_jobs.jobs SET status = 'failed', finished_at = now() - interval '8 days' WHERE kind = 'old_failed'`;
  await database.owner`UPDATE ub_jobs.jobs SET status = 'done', finished_at = now() - interval '6 days' WHERE kind = 'new_done'`;
  const [{ n }] = (await db.asSystem((sql) => sql<{ n: number }[]>`SELECT ub_jobs.cleanup(7) AS n`)) as unknown as [
    { n: number },
  ];
  assert.equal(n, 2);
  assert.deepEqual(
    (await jobs()).map((j) => j.kind),
    ['new_done', 'pending'],
  );
});
