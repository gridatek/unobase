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
/** Another backend's: what it runs is never a part of the test's transactions. */
let worker: Db;

before(async () => {
  database = await startDatabase();
  db = dbFor(database.app);
  worker = dbFor(database.app);
});

after(async () => {
  await database?.stop();
});

beforeEach(async () => {
  // Each test starts with an empty queue: claims see only its own jobs.
  await database.owner`DELETE FROM ub.jobs`;
  await database.owner`DELETE FROM ub.schedules`;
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
  run_at: string;
  last_error: string | null;
}

async function newUser(): Promise<string> {
  const id = randomUUID();
  await database.owner`INSERT INTO ub.users (id, name, email, email_verified) VALUES (${id}, '', ${`${id}@example.com`}, false)`;
  return id;
}

async function jobs(): Promise<JobRow[]> {
  return [...(await database.owner<JobRow[]>`SELECT * FROM ub.jobs ORDER BY id`)];
}

const enqueueAs = (user: string | null, kind: string, payload: object = {}) =>
  db.asUser(
    user,
    async (sql) =>
      (await sql<{ id: string }[]>`SELECT ub.enqueue_job(${kind}, ${sql.json(payload as never)}) AS id`)[0]!.id,
  );

const claim = (kinds: string[], howMany = 10, lease = 300) =>
  worker.asSystem(async (sql) => [
    ...(await sql<JobRow[]>`SELECT * FROM ub.claim_jobs(${kinds}, ${howMany}, ${lease}) ORDER BY id`),
  ]);

const nextRun = async (cron: string, after: string) => {
  const [row] = await database.owner<{ t: string }[]>`SELECT ub.next_run(${cron}, ${after}::timestamptz) AS t`;
  return new Date(row!.t).toISOString();
};

test('a job runs as whoever enqueued it: the user, an anonymous visitor, or system', async () => {
  const user = await newUser();
  await enqueueAs(user, 'a_user_job', { n: 1 });
  await enqueueAs(null, 'an_anonymous_job');
  await db.asSystem((sql) => sql`SELECT ub.enqueue_job('a_system_job')`);

  const rows = await jobs();
  assert.deepEqual(
    rows.map((j) => [j.kind, j.run_as, j.user_id, j.status, j.attempts]),
    [
      ['a_user_job', 'user', user, 'pending', 0],
      ['an_anonymous_job', 'anonymous', null, 'pending', 0],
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
        await sql`SELECT ub.enqueue_job('rolled_back')`;
        throw new Error('rollback');
      }),
      /rollback/,
    );
    assert.deepEqual(await jobs(), []);

    await db.asSystem((sql) => sql`SELECT ub.enqueue_job('committed')`);
    for (let i = 0; i < 50 && woken.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(woken, ['']);
  } finally {
    await listener.unlisten();
  }
});

test("creating a demo project enqueues its three jobs, as the project's owner", async () => {
  const user = await newUser();
  const [project] = await db.asUser(user, (sql) => sql<{ id: string }[]>`SELECT * FROM fn.create_project('Jobs')`);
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

const enqueueReport = () =>
  db.asSystem(
    async (sql) =>
      (await sql<{ id: string }[]>`SELECT ub.enqueue_job('report', unique_key => 'report:1') AS id`)[0]!.id,
  );

test('a unique key: one job waits, and one more while it runs, which starts after it', async () => {
  const first = await enqueueReport();
  assert.equal(await enqueueReport(), first, 'pending: the same job');
  await claim(['report']);
  // The running job may have read its data before this change: another one is needed.
  const second = await enqueueReport();
  assert.notEqual(second, first, 'running: a new job');
  assert.equal(await enqueueReport(), second, 'and only one');
  assert.deepEqual(await claim(['report']), [], 'never two at once: the older could finish last');
  await db.asSystem((sql) => sql`SELECT ub.finish_job(${first}, 1)`);
  assert.deepEqual(
    (await claim(['report'])).map((j) => j.id),
    [second],
  );
});

test('a unique key: a waiting job does not start before the change it is enqueued for is committed', async () => {
  const id = await enqueueReport();
  await db.asSystem(async (sql) => {
    assert.equal((await sql<{ id: string }[]>`SELECT ub.enqueue_job('report', unique_key => 'report:1') AS id`)[0]!.id, id);
    assert.deepEqual(await claim(['report']), [], 'it would not see the change');
  });
  assert.equal((await claim(['report'])).length, 1);
});

test('a unique key: a failed attempt is not retried when a newer job waits, which runs instead', async () => {
  const first = await enqueueReport();
  await claim(['report']);
  const second = await enqueueReport();
  const [failed] = await db.asSystem((sql) => sql<{ s: string }[]>`SELECT ub.fail_job(${first}, 1, 'boom') AS s`);
  assert.equal(failed!.s, 'a newer job with its unique key runs instead');
  assert.deepEqual(
    (await jobs()).map((j) => [j.id, j.status, j.last_error]),
    [
      [first, 'failed', 'boom'],
      [second, 'pending', null],
    ],
  );
  assert.deepEqual(
    (await claim(['report'])).map((j) => j.id),
    [second],
  );
});

test('enqueue refuses invalid kinds, payloads and max_attempts', async () => {
  const refuse = (call: string, message: RegExp) =>
    assert.rejects(
      db.asSystem((sql) => sql.unsafe(`SELECT ${call}`)),
      message,
    );
  await refuse(`ub.enqueue_job('Bad-Kind')`, /Invalid job kind/);
  await refuse(`ub.enqueue_job('x', jsonb_build_object('a', repeat('x', 70000)))`, /at most 64 KB/);
  await refuse(`ub.enqueue_job('x', max_attempts => 0)`, /max_attempts must be from 1 to 100/);
  // PostgreSQL cuts a function's name at 63 characters: a longer kind would run the SQL handler of another one.
  await refuse(`ub.enqueue_job(repeat('x', 60))`, /Invalid job kind/);
  // A schedule's jobs have the same rules, said when it is declared.
  await refuse(`ub.schedule_job('n', '* * * * *', 'Bad-Kind')`, /Invalid job kind/);
  await refuse(`ub.schedule_job('n', '* * * * *', repeat('x', 60))`, /Invalid job kind/);
  await refuse(`ub.schedule_job('n', '* * * * *', 'x', jsonb_build_object('a', repeat('x', 70000)))`, /at most 64 KB/);
  assert.deepEqual(await jobs(), []);
  await db.asSystem((sql) => sql`SELECT ub.enqueue_job(repeat('x', 59))`);
});

test('requests can enqueue, but not read the queue, claim, or schedule', async () => {
  const user = await newUser();
  for (const who of [user, null]) {
    await assert.rejects(
      db.asUser(who, (sql) => sql`SELECT * FROM ub.jobs`),
      /permission denied/,
    );
    await assert.rejects(
      db.asUser(who, (sql) => sql`SELECT * FROM ub.claim_jobs('{x}', 1)`),
      /permission denied/,
    );
    await assert.rejects(
      db.asUser(who, (sql) => sql`SELECT ub.schedule_job('evil', '* * * * *', 'x')`),
      /permission denied/,
    );
  }
});

test('claim takes due jobs of the given kinds or with a SQL handler, oldest first, each once', async () => {
  await db.asSystem(async (sql) => {
    await sql`SELECT ub.enqueue_job('mine', '{"n": 1}')`;
    await sql`SELECT ub.enqueue_job('not_mine')`; // no code handler here, no SQL handler: waits
    await sql`SELECT ub.enqueue_job('summarize_project', '{}')`; // ub.job_summarize_project exists
    await sql`SELECT ub.enqueue_job('mine', '{"n": 2}', run_at => now() + interval '1 hour')`; // not due
    await sql`SELECT ub.enqueue_job('mine', '{"n": 3}')`;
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

test('an urgent job goes before those that waited longer, at each of its attempts', async () => {
  await db.asSystem(async (sql) => {
    await sql`SELECT ub.enqueue_job('mail', '{"n": 1}') FROM generate_series(1, 3)`;
    await sql`SELECT ub.enqueue_job('other', run_at => now() - interval '1 hour')`;
    await sql`SELECT ub.enqueue_job('mail', '{"n": "later"}', urgent => true, run_at => now() + interval '1 hour')`;
  });
  // A request can say it too: someone waits for the answer.
  await db.asUser(null, (sql) => sql`SELECT ub.enqueue_job('mail', '{"n": "code"}', urgent => true)`);

  const [first] = await claim(['mail', 'other'], 1);
  assert.deepEqual([first!.payload, first!.run_as], [{ n: 'code' }, 'anonymous']);
  await db.asSystem((sql) => sql`SELECT ub.fail_job(${first!.id}, 1, 'the mail server is away')`);
  assert.equal((await claim(['mail', 'other'], 1))[0]!.kind, 'other', 'not before its retry time');
  await database.owner`UPDATE ub.jobs SET run_at = now() WHERE id = ${first!.id}`;
  assert.deepEqual((await claim(['mail', 'other'], 1)).map((j) => [j.id, j.attempts]), [[first!.id, 2]]);
  assert.deepEqual((await claim(['mail', 'other'])).map((j) => j.payload), [{ n: 1 }, { n: 1 }, { n: 1 }]);
});

test('a unique key: a waiting job becomes urgent when it is enqueued again as urgent, and stays so', async () => {
  const enqueue = (urgent: boolean) =>
    db.asSystem(async (sql) => (await sql<{ id: string }[]>`SELECT ub.enqueue_job('report', unique_key => 'report:1', urgent => ${urgent}) AS id`)[0]!.id);
  await db.asSystem((sql) => sql`SELECT ub.enqueue_job('other', run_at => now() - interval '1 hour')`);
  const id = await enqueue(false);
  assert.equal(await enqueue(true), id);
  assert.equal(await enqueue(false), id);
  assert.deepEqual((await claim(['report', 'other'], 1)).map((j) => j.id), [id]);
});

test('several kinds wait: each has its turn, however many jobs the others have; one alone has every place', async () => {
  const add = (kind: string, n: number) => db.asSystem((sql) => sql`SELECT ub.enqueue_job(${kind}) FROM generate_series(1, ${n}::integer)`);
  const kinds = ['push', 'report', 'import'];
  const take = async (howMany: number, recent: string[] = []) => {
    const taken = await worker.asSystem((sql) => sql<JobRow[]>`SELECT * FROM ub.claim_jobs(${kinds}, ${howMany}, 300, ${recent})`);
    return taken.map((j) => j.kind).sort();
  };
  const finish = (kind: string) =>
    database.owner`UPDATE ub.jobs SET status = 'done', finished_at = now() WHERE id = (SELECT id FROM ub.jobs WHERE status = 'running' AND kind = ${kind} LIMIT 1)`;

  await add('push', 20);
  assert.deepEqual(await take(3), ['push', 'push', 'push'], 'alone');
  await add('report', 5);
  await finish('push');
  assert.deepEqual(await take(2), ['report', 'report'], 'the one that has the fewest places');
  await finish('push');
  await finish('push');
  await finish('report');
  assert.deepEqual(await take(2), ['push', 'push'], 'one report runs, no push');

  // As many running of each, or a single place: the kind this instance took the longest ago, one it never took first.
  await database.owner`UPDATE ub.jobs SET status = 'done', finished_at = now() WHERE status = 'running'`;
  await add('import', 1);
  assert.deepEqual(await take(1, ['push', 'report']), ['import']);
  await finish('import');
  assert.deepEqual(await take(1, ['push', 'report', 'import']), ['push']);
  await finish('push');
  assert.deepEqual(await take(1, ['report', 'import', 'push']), ['report']);
});

test('two instances claiming at once never take the same job', async () => {
  await db.asSystem(
    (sql) => sql`SELECT ub.enqueue_job('mine', jsonb_build_object('n', n)) FROM generate_series(1, 20) n`,
  );
  const results = await Promise.all(Array.from({ length: 4 }, () => claim(['mine'], 3)));
  const ids = results.flat().map((j) => j.id);
  assert.equal(ids.length, 12);
  assert.equal(new Set(ids).size, 12);
});

test('a failed attempt is retried later with backoff, then fails for good after max_attempts', async () => {
  const id = await db.asSystem(
    async (sql) => (await sql<{ id: string }[]>`SELECT ub.enqueue_job('flaky', max_attempts => 2) AS id`)[0]!.id,
  );
  await claim(['flaky']);
  const fail = (attempt: number) =>
    db.asSystem(
      async (sql) => (await sql<{ s: string | null }[]>`SELECT ub.fail_job(${id}, ${attempt}, 'boom') AS s`)[0]!.s,
    );

  assert.equal(await fail(1), 'will retry');
  let [job] = await jobs();
  const delay = (Date.parse(job!.run_at) - Date.now()) / 1000;
  assert.ok(delay > 3 && delay <= 5.5, `retried in about 5 s, got ${delay}`);
  assert.equal(job!.last_error, 'boom');
  assert.deepEqual(await claim(['flaky']), [], 'not before its retry time');

  await database.owner`UPDATE ub.jobs SET run_at = now()`;
  assert.equal((await claim(['flaky']))[0]!.attempts, 2);
  assert.equal(await fail(1), null, 'an older attempt changes nothing');
  assert.equal(await fail(2), 'no attempt left');
  [job] = await jobs();
  assert.equal(job!.status, 'failed');
  assert.deepEqual(await claim(['flaky']), []);
});

test('a job whose lease ended is taken again, or failed when no attempt is left', async () => {
  await db.asSystem(async (sql) => {
    await sql`SELECT ub.enqueue_job('lost', '{"n": 1}')`;
    await sql`SELECT ub.enqueue_job('lost', '{"n": 2}', max_attempts => 1)`;
  });
  assert.equal((await claim(['lost'])).length, 2);
  await database.owner`UPDATE ub.jobs SET locked_until = now() - interval '1 second'`;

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
    (await db.asSystem((sql) => sql<{ ok: boolean }[]>`SELECT ub.finish_job(${first!.id}, 1) AS ok`))[0]!.ok,
    false,
  );
});

test("a job run again after it failed isn't its former attempt's, still running somewhere: that one changes nothing", async () => {
  await db.asSystem((sql) => sql`SELECT ub.enqueue_job('slow', max_attempts => 1)`);
  const [{ id }] = (await claim(['slow'])) as [JobRow];
  await database.owner`UPDATE ub.jobs SET locked_until = now() - interval '1 second'`;
  assert.deepEqual(await claim(['slow']), [], 'its instance is thought to be gone: failed');
  // By hand, as an admin's route does (docs/features/jobs.md, "Retries and failures").
  await database.owner`UPDATE ub.jobs SET status = 'pending', attempts = 0, run_at = now() WHERE id = ${id}`;
  assert.deepEqual((await claim(['slow'])).map((j) => [j.id, j.attempts]), [[id, 1]]);

  const [former] = await db.asSystem((sql) => sql`SELECT ub.fail_job(${id}, 1, 'boom') AS failed, ub.finish_job(${id}, 1) AS finished`);
  assert.deepEqual({ ...former }, { failed: null, finished: false });
  assert.equal((await jobs())[0]!.status, 'running');
  const [now] = await db.asSystem((sql) => sql`SELECT ub.finish_job(${id}, 2) AS finished`);
  assert.equal(now!['finished'], true);
});

test("a job that can't be locked now, its lease ended and no attempt left, doesn't hold up the others", async () => {
  await db.asSystem((sql) => sql`SELECT ub.enqueue_job('lost', max_attempts => 1)`);
  await claim(['lost']);
  await database.owner`UPDATE ub.jobs SET locked_until = now() - interval '1 second'`;
  await enqueueAs(null, 'other');
  await db.asSystem(async (sql) => {
    await sql`SELECT 1 FROM ub.jobs WHERE kind = 'lost' FOR UPDATE`;
    const claimed = await worker.asSystem(async (other) => {
      await other`SET LOCAL lock_timeout = '1s'`;
      return other<JobRow[]>`SELECT * FROM ub.claim_jobs(${['other', 'lost']}, 10)`;
    });
    assert.deepEqual(claimed.map((j) => j.kind), ['other']);
  });
  await claim(['lost']);
  assert.equal((await jobs()).find((j) => j.kind === 'lost')!.status, 'failed', 'the next time');
});

test('the lease of running jobs is extended, not that of another attempt', async () => {
  await enqueueAs(null, 'long');
  await enqueueAs(null, 'long');
  const [mine, retaken] = await claim(['long'], 2, 1);
  await db.asSystem((sql) => sql`SELECT ub.extend_jobs(${[mine!.id, retaken!.id]}::bigint[], ${[1, 2]}::integer[], 300)`);
  await database.owner`SELECT pg_sleep(1.1)`;
  assert.deepEqual(
    (await claim(['long'])).map((j) => [j.id, j.attempts]),
    [[retaken!.id, 2]],
  );
});

test("a running job that is locked doesn't stop the leases of the others", async () => {
  await enqueueAs(null, 'locked');
  await enqueueAs(null, 'other');
  const [locked, other] = await claim(['locked', 'other'], 2, 1);
  await db.asSystem(async (sql) => {
    await sql`SELECT 1 FROM ub.jobs WHERE id = ${locked!.id} FOR UPDATE`;
    await worker.asSystem(async (mine) => {
      await mine`SET LOCAL lock_timeout = '1s'`;
      await mine`SELECT ub.extend_jobs(${[locked!.id, other!.id]}::bigint[], ${[1, 1]}::integer[], 300)`;
    });
  });
  await database.owner`SELECT pg_sleep(1.1)`;
  assert.deepEqual((await claim(['locked', 'other'])).map((j) => j.kind), ['locked']);
});

test('a job with no attempt left is not taken again, even unlocked while the lost ones are looked for', async () => {
  await db.asSystem((sql) => sql`SELECT ub.enqueue_job(k, max_attempts => 1) FROM unnest('{locked,lost}'::text[]) k`);
  await claim(['locked', 'lost']);
  await database.owner`UPDATE ub.jobs SET locked_until = now() - interval '1 second'`;
  // Failing the lost one waits for the other transaction: 'locked' was skipped, and is free just after.
  await database.owner.unsafe(`
    CREATE FUNCTION public.test_waits() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
        PERFORM pg_advisory_xact_lock(4242);
        RETURN NEW;
    END
    $$;
    CREATE TRIGGER test_waits BEFORE UPDATE ON ub.jobs FOR EACH ROW WHEN (NEW.status = 'failed') EXECUTE FUNCTION public.test_waits()`);
  try {
    let claimed: Promise<JobRow[]>;
    await db.asSystem(async (sql) => {
      await sql`SELECT pg_advisory_xact_lock(4242), id FROM ub.jobs WHERE kind = 'locked' FOR UPDATE`;
      claimed = claim(['locked', 'lost']);
      const waits = async () => (await database.owner`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`).length > 0;
      for (let i = 0; i < 100 && !(await waits()); i++) await new Promise((r) => setTimeout(r, 20));
      assert.ok(await waits());
    });
    assert.deepEqual(await claimed!, []);
  } finally {
    await database.owner.unsafe('DROP TRIGGER test_waits ON ub.jobs; DROP FUNCTION public.test_waits()');
  }
  await claim([]);
  assert.deepEqual((await jobs()).map((j) => [j.kind, j.status, j.attempts]), [['locked', 'failed', 1], ['lost', 'failed', 1]]);
});

test('the kinds nobody runs here: due for a minute, without a handler', async () => {
  await db.asSystem(async (sql) => {
    for (const kind of ['typo', 'typo', 'mine', 'summarize_project']) {
      await sql`SELECT ub.enqueue_job(${kind}, run_at => now() - interval '2 minutes')`;
    }
    await sql`SELECT ub.enqueue_job('just_now')`;
  });
  const kinds = await db.asSystem((sql) => sql<{ kind: string }[]>`SELECT kind FROM ub.unhandled_kinds(${['mine']}) AS kind`);
  assert.deepEqual(
    kinds.map((k) => k.kind),
    ['typo'],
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
  assert.equal(await nextRun('0 0 29 2 *', '2096-03-01T00:00:00Z'), '2104-02-29T00:00:00.000Z', '2100 has no February 29');
  assert.equal(await nextRun('0 0 29 2 */7', from), '2032-02-29T00:00:00.000Z', 'February 29, a Sunday');
  assert.equal(await nextRun('0 0 29 2 */7', '2088-03-01T00:00:00Z'), '2128-02-29T00:00:00.000Z', 'the longest wait: 40 years');
  assert.equal(await nextRun('0 12 15 * 1', from), '2026-12-07T12:00:00.000Z', 'day 15 or a Monday');
  // A step of * is kept, and isn't a restricted day: both days must match, as in cron.
  assert.equal(await nextRun('0 3 */2 * *', from), '2026-12-07T03:00:00.000Z', 'odd days');
  assert.equal(await nextRun('0 3 * * */3', from), '2026-12-06T03:00:00.000Z', 'Sunday, Wednesday, Saturday');
  assert.equal(await nextRun('0 3 * * */3', '2026-12-06T10:00:00Z'), '2026-12-09T03:00:00.000Z');
  assert.equal(await nextRun('0 3 */10 * 1', from), '2026-12-21T03:00:00.000Z', 'day 1, 11, 21 or 31, and a Monday');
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
  const next = Date.parse((
    await database.owner<{ t: string }[]>`SELECT ub.schedule_job('every_minute', '* * * * *', 'tick', '{"a": 1}') AS t`
  )[0]!.t);
  assert.ok(next > Date.now() && next <= Date.now() + 60_000);
  const enqueueDue = () =>
    db.asSystem(async (sql) => (await sql<{ n: number }[]>`SELECT ub.enqueue_due_jobs() AS n`)[0]!.n);

  assert.equal(await enqueueDue(), 0, 'not due yet');
  await database.owner`UPDATE ub.schedules SET next_run_at = now() - interval '1 second'`;
  assert.equal(await enqueueDue(), 1);
  assert.deepEqual(
    (await jobs()).map((j) => [j.kind, j.run_as, j.payload]),
    [['tick', 'system', { a: 1 }]],
  );
  const [schedule] = await database.owner<{ next_run_at: string; last_run_at: string }[]>`SELECT * FROM ub.schedules`;
  assert.ok(Date.parse(schedule!.next_run_at) > Date.now());
  assert.ok(schedule!.last_run_at);

  // Due again while the previous run is still pending, then running: skipped.
  await database.owner`UPDATE ub.schedules SET next_run_at = now() - interval '1 second'`;
  assert.equal(await enqueueDue(), 0);
  assert.equal((await claim(['tick'])).length, 1);
  await database.owner`UPDATE ub.schedules SET next_run_at = now() - interval '1 second'`;
  assert.equal(await enqueueDue(), 0);
  assert.equal((await jobs()).length, 1);
  // Several instances at once: one run.
  await database.owner`DELETE FROM ub.jobs`;
  await database.owner`UPDATE ub.schedules SET next_run_at = now() - interval '1 second'`;
  const created = await Promise.all([enqueueDue(), enqueueDue(), enqueueDue()]);
  assert.equal(
    created.reduce((a, b) => a + b, 0),
    1,
  );
});

test('schedules: a run that starts while the next one is due is seen, and the next one skipped', async () => {
  await database.owner`SELECT ub.schedule_job('every_minute', '* * * * *', 'tick')`;
  const enqueueDue = async () => {
    await database.owner`UPDATE ub.schedules SET next_run_at = now() - interval '1 second'`;
    return db.asSystem(async (sql) => (await sql<{ n: number }[]>`SELECT ub.enqueue_due_jobs() AS n`)[0]!.n);
  };
  assert.equal(await enqueueDue(), 1);
  let next: Promise<number>;
  await worker.asSystem(async (sql) => {
    await sql`SELECT * FROM ub.claim_jobs('{tick}', 1)`; // not committed yet
    next = enqueueDue();
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  assert.equal(await next!, 0);
  assert.deepEqual((await jobs()).map((j) => j.status), ['running']);
});

test('declaring a schedule again keeps its next run time, unless its cron changed', async () => {
  const schedule = (cron: string) =>
    database.owner<{ t: string }[]>`SELECT ub.schedule_job('daily', ${cron}, 'tick') AS t`.then((r) => new Date(r[0]!.t).toISOString());
  await schedule('0 3 * * *');
  await database.owner`UPDATE ub.schedules SET next_run_at = '2030-01-01T03:00:00Z'`;
  assert.equal(await schedule('0 3 * * *'), '2030-01-01T03:00:00.000Z');
  assert.notEqual(await schedule('0 4 * * *'), '2030-01-01T03:00:00.000Z');
  await assert.rejects(schedule('nope'), /Invalid cron/);

  const unschedule = () =>
    database.owner<{ ok: boolean }[]>`SELECT ub.unschedule_job('daily') AS ok`.then((r) => r[0]!.ok);
  assert.equal(await unschedule(), true);
  assert.equal(await unschedule(), false);
});

test('the demo declares its nightly schedule', async () => {
  // beforeEach emptied the table: run the declaration again, as a migration would.
  await database.owner`SELECT ub.schedule_job('demo_nightly', '0 3 * * *', 'count_users')`;
  const [row] = await database.owner<{ kind: string; next_run_at: string }[]>`SELECT * FROM ub.schedules`;
  assert.equal(row!.kind, 'count_users');
  assert.equal(new Date(row!.next_run_at).getUTCHours(), 3);
});

test('cleanup deletes finished jobs older than the retention, and only those', async () => {
  await db.asSystem(async (sql) => {
    for (const kind of ['old_done', 'old_failed', 'new_done', 'pending']) await sql`SELECT ub.enqueue_job(${kind})`;
  });
  await database.owner`UPDATE ub.jobs SET status = 'done', finished_at = now() - interval '8 days' WHERE kind = 'old_done'`;
  await database.owner`UPDATE ub.jobs SET status = 'failed', finished_at = now() - interval '8 days' WHERE kind = 'old_failed'`;
  await database.owner`UPDATE ub.jobs SET status = 'done', finished_at = now() - interval '6 days' WHERE kind = 'new_done'`;
  const [{ n }] = (await db.asSystem((sql) => sql<{ n: number }[]>`SELECT ub.cleanup_jobs(7) AS n`)) as unknown as [
    { n: number },
  ];
  assert.equal(n, 2);
  assert.deepEqual(
    (await jobs()).map((j) => j.kind),
    ['new_done', 'pending'],
  );
});
