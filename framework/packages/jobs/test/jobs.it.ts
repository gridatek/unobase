/**
 * The Node job worker (docs/features/jobs.md), on PostgreSQL migrated by Flyway with the demo's db/ folder: SQL and code
 * handlers, as the job's identity, retries, rollback of a failed SQL handler, concurrency, kinds it can't run,
 * several instances on one queue, schedules, and stopping. The SQL itself is tested in jobs-sql.it.ts. Needs Docker.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { after, afterEach, before, beforeEach, test } from 'node:test';

import { APP_PASSWORD, APP_USER, type Database, start, startDatabase } from '@unobase/testing';

import { createUnobase } from '@unobase/core';
import { type Db, dbFor } from '../../core/src/db.ts';
import { jobs, type JobsOptions } from '../src/feature.ts';
import { type Job, JobWorker, type JobWorkerOptions, NoRetry } from '../src/worker.ts';

let database: Database;
let db: Db;
const workers: JobWorker[] = [];

before(async () => {
  database = await startDatabase();
  db = dbFor(database.app);
  await database.owner`
    CREATE FUNCTION ub.job_test_fails(payload jsonb) RETURNS void LANGUAGE plpgsql AS $$
    BEGIN
        UPDATE public.projects SET name = 'changed' WHERE id = CAST(payload ->> 'id' AS uuid);
        RAISE EXCEPTION 'test_fails always fails';
    END
    $$`;
  await database.owner`
    CREATE FUNCTION ub.job_test_never_ends(payload jsonb) RETURNS void LANGUAGE plpgsql AS $$
    BEGIN
        UPDATE public.projects SET name = 'changed' WHERE id = CAST(payload ->> 'id' AS uuid);
        PERFORM pg_sleep(30);
    END
    $$`;
});

after(async () => {
  await database?.stop();
});

beforeEach(async () => {
  await database.owner`DELETE FROM ub.jobs`;
  await database.owner`DELETE FROM ub.schedules`;
});

afterEach(async () => {
  await Promise.all(workers.splice(0).map((w) => w.stop()));
});

function worker(options: Partial<JobWorkerOptions> = {}, pool: Db = db): JobWorker {
  const w = new JobWorker(pool, database.pool(APP_USER, APP_PASSWORD, 1), { concurrency: 2, timeoutSeconds: 60, retentionDays: 7, pollMs: 100, scheduleMs: 100, ...options });
  workers.push(w);
  return w;
}

async function waitFor<T>(what: string, check: () => Promise<T | undefined | false>, timeoutMs = 10_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function newUser(): Promise<string> {
  const id = randomUUID();
  await database.owner`INSERT INTO ub.users (id, name, email, email_verified) VALUES (${id}, '', ${`${id}@example.com`}, false)`;
  return id;
}

const createProject = (user: string, name: string) =>
  db.asUser(user, async (sql) => (await sql<{ id: string }[]>`SELECT * FROM fn.create_project(${name})`)[0]!);

const enqueue = (kind: string, payload: object = {}, user: string | null | 'system' = 'system') => {
  const run = async (sql: Parameters<Parameters<Db['asSystem']>[0]>[0]) =>
    (await sql<{ id: string }[]>`SELECT ub.enqueue_job(${kind}, ${sql.json(payload as never)}) AS id`)[0]!.id;
  return user === 'system' ? db.asSystem(run) : db.asUser(user, run);
};

const job = async (id: string) =>
  (
    await database.owner<
      { status: string; attempts: number; last_error: string | null }[]
    >`SELECT status, attempts, last_error FROM ub.jobs WHERE id = ${id}`
  )[0]!;

test("the demo's SQL handler fills a new project's summary, as its owner", async () => {
  const user = await newUser();
  const seen: Job[] = [];
  const w = worker().handle('announce_project', async (j) => {
    seen.push(j);
  });
  await w.start();
  const project = await createProject(user, 'Background');

  const summary = await waitFor('the summary', async () => {
    const [row] = await database.owner<
      { summary: string | null }[]
    >`SELECT summary FROM public.projects WHERE id = ${project.id}`;
    return row?.summary ?? undefined;
  });
  assert.match(summary, /^"Background", created on \d{4}-\d\d-\d\d at \d\d:\d\d UTC by you\.$/);
  await waitFor('the code handler', async () => seen.length === 1);
  assert.deepEqual(
    (await database.owner<{ kind: string; status: string }[]>`SELECT kind, status FROM ub.jobs ORDER BY id`).map(
      (r) => [r.kind, r.status],
    ),
    [
      ['summarize_project', 'done'],
      ['announce_project', 'done'],
      // The email to the owner (docs/features/email.md) waits: this worker has no send_email handler.
      ['send_email', 'pending'],
    ],
  );
});

test('worker bookkeeping needs no application transactions, but a system handler keeps its storage settings', async () => {
  const url = 'https://files.example.com';
  const pool = dbFor(database.app, url);
  let transactions = 0;
  const counted: Db = {
    ...pool,
    asSystem(work, options) {
      transactions++;
      return pool.asSystem(work, options);
    },
  };
  const success = await enqueue('read_url');
  const failure = await enqueue('reject_job');
  let seen: string | undefined;
  const w = worker({}, counted)
    .handle('read_url', async () => {
      const [row] = await counted.transaction((sql) => sql<{ url: string }[]>`SELECT current_setting('app.storage_url') AS url`);
      seen = row!.url;
    })
    .handle('reject_job', async () => { throw new NoRetry('rejected'); });
  await w.start();
  await waitFor('success', async () => (await job(success)).status === 'done');
  await waitFor('failure', async () => (await job(failure)).status === 'failed');
  assert.equal(seen, url);
  assert.equal(transactions, 1, 'only the handler requested a transaction');
});

test('a code handler gets the job, and db.transaction runs as its user (RLS)', async () => {
  const alice = await newUser();
  const bob = await newUser();
  const aliceProject = await createProject(alice, 'Alice');
  await createProject(bob, 'Bob');
  await database.owner`DELETE FROM ub.jobs`; // the demo's own jobs

  const got: { job: Job; visible: string[]; userId: string }[] = [];
  const w = worker().handle('inspect', async (j) => {
    const rows = await db.transaction(
      (sql) => sql<{ name: string; me: string }[]>`SELECT name, ub.user_id() AS me FROM public.projects`,
    );
    got.push({ job: j, visible: rows.map((r) => r.name), userId: rows[0]?.me ?? '' });
  });
  await w.start();
  const id = await enqueue('inspect', { project: aliceProject.id }, alice);

  await waitFor('the handler', async () => got.length === 1);
  const [{ job: j, visible, userId }] = got as [(typeof got)[0]];
  assert.deepEqual(
    [j.id, j.kind, j.payload, j.runAs, j.userId, j.attempt, j.maxAttempts],
    [id, 'inspect', { project: aliceProject.id }, 'user', alice, 1, 5],
  );
  assert.deepEqual(visible, ['Alice'], "only Alice's projects");
  assert.equal(userId, alice);
  await waitFor('done', async () => (await job(id)).status === 'done');
});

test('a failed attempt is retried, with its error kept', async () => {
  let calls = 0;
  const w = worker().handle('flaky', () => {
    calls++;
    if (calls === 1) throw new Error('first try fails');
  });
  await w.start();
  const id = await enqueue('flaky');

  await waitFor('the failure', async () => (await job(id)).status === 'pending' && calls === 1);
  assert.equal((await job(id)).last_error, 'first try fails');
  await database.owner`UPDATE ub.jobs SET run_at = now() WHERE id = ${id}`; // skip the 5 s wait
  await waitFor('the retry', async () => (await job(id)).status === 'done');
  assert.equal(calls, 2);
  assert.equal((await job(id)).attempts, 2);
});

test('NoRetry: failed at once, with its error, whatever attempts are left', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const w = worker().handle('hopeless', () => {
    throw new NoRetry('no such customer');
  });
  await w.start();
  const id = await enqueue('hopeless');
  await waitFor('the failure', async () => (await job(id)).status === 'failed');
  assert.deepEqual({ ...(await job(id)) }, { status: 'failed', attempts: 1, last_error: 'no such customer' });
  await waitFor('the log', async () => warn.mock.calls.length > 0);
  assert.equal(warn.mock.calls[0]!.arguments[0], `Unobase: job hopeless #${id} failed (attempt 1 of 5, not retried): no such customer`);
});

test("a failed job's error is never empty, whatever its handler throws", async () => {
  // A connection refused on both addresses of a host: an AggregateError, its own message empty.
  const refused = () =>
    new Promise<void>((_, reject) => {
      connect({
        host: 'both.example.com',
        port: 1,
        autoSelectFamily: true,
        lookup: (_host, _options, done) =>
          done(null, [
            { address: '127.0.0.1', family: 4 },
            { address: '::1', family: 6 },
          ]),
      }).on('error', reject);
    });
  const handlers: Record<string, [() => Promise<void>, RegExp]> = {
    fails_refused: [refused, /^connect E\w+ 127\.0\.0\.1:1.*; connect E\w+ ::1:1/],
    fails_code: [() => Promise.reject(Object.assign(new Error(''), { code: 'ESOCKET' })), /^ESOCKET$/],
    fails_name: [() => Promise.reject(new TypeError('')), /^TypeError$/],
    fails_text: [() => Promise.reject('plain'), /^plain$/],
  };
  const w = worker();
  for (const [kind, [run]] of Object.entries(handlers)) w.handle(kind, run);
  await w.start();
  for (const [kind, [, expected]] of Object.entries(handlers)) {
    const id = await enqueue(kind);
    await waitFor(`${kind} to fail`, async () => (await job(id)).attempts === 1 && (await job(id)).status === 'pending');
    assert.match((await job(id)).last_error ?? '', expected, kind);
  }
});

test("a failed SQL handler's changes are rolled back", async () => {
  const user = await newUser();
  const project = await createProject(user, 'Unchanged');
  await database.owner`DELETE FROM ub.jobs`;
  const w = worker();
  await w.start();
  const id = await enqueue('test_fails', { id: project.id }, user);

  await waitFor('the failure', async () => (await job(id)).last_error !== null);
  assert.deepEqual(await job(id), { status: 'pending', attempts: 1, last_error: 'test_fails always fails' });
  const [row] = await database.owner<{ name: string }[]>`SELECT name FROM public.projects WHERE id = ${project.id}`;
  assert.equal(row!.name, 'Unchanged');
});

test("a SQL handler gets the payload as it was enqueued: JavaScript would round its big numbers", async () => {
  await database.owner`
    CREATE FUNCTION ub.job_test_payload(payload jsonb) RETURNS void LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION '%', payload; END $$`;
  await worker().start();
  const [row] = await database.owner<{ id: string }[]>`
    SELECT ub.enqueue_job('test_payload', '{"id": 9007199254740993, "amount": 12345678901234567.80}') AS id`;
  await waitFor('the handler', async () => (await job(row!.id)).last_error !== null);
  assert.equal((await job(row!.id)).last_error, '{"id": 9007199254740993, "amount": 12345678901234567.80}');
});

const OVER = 'Stopped after 0.5 s, its time limit (jobs.timeout-seconds)';
/** The queries of the tests that would still run: stopped with their job. */
const sleeping = async () =>
  (await database.owner<{ n: number }[]>`
    SELECT CAST(count(*) AS integer) AS n FROM pg_stat_activity WHERE state = 'active' AND query ~ 'pg_sleep|never_ends' AND pid <> pg_backend_pid()`)[0]!.n;

test('a handler that never ends: at its time limit the attempt fails, to be tried again, and its place goes to the next job', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const given: Job[] = [];
  const w = worker({ concurrency: 1, timeoutSeconds: 0.5 })
    .handle('hangs', (j) => {
      given.push(j);
      return new Promise(() => {});
    })
    .handle('next_one', (j) => void given.push(j));
  const id = await enqueue('hangs');
  const next = await enqueue('next_one');
  await w.start();
  await waitFor('the next job', async () => (await job(next)).status === 'done');
  assert.deepEqual({ ...(await job(id)) }, { status: 'pending', attempts: 1, last_error: OVER });
  assert.match(String(warn.mock.calls[0]!.arguments[0]), new RegExp(`^Unobase: job hangs #${id} failed \\(attempt 1 of 5, .*\\): ${OVER.replace(/[.()]/g, '\\$&')}$`));

  await database.owner`UPDATE ub.jobs SET run_at = now() WHERE id = ${id}`; // skip the 5 s wait
  await waitFor('the second attempt', async () => (await job(id)).attempts === 2 && (await job(id)).status === 'pending');
  await new Promise((r) => setTimeout(r, 600)); // past the limit of the one that ended in time
  assert.deepEqual(given.map((j) => [j.kind, j.signal.aborted]), [['hangs', true], ['next_one', false], ['hangs', true]]);
});

test('job.signal stops what a handler calls', async () => {
  // A service that takes the call and never answers.
  let left = 0;
  const service = createServer((_, response) => void response.on('close', () => left++)).listen(0, '127.0.0.1');
  await new Promise((r) => service.once('listening', r));
  try {
    let error: unknown;
    const w = worker({ timeoutSeconds: 0.5 }).handle('calls_out', async (j) => {
      await fetch(`http://127.0.0.1:${(service.address() as AddressInfo).port}`, { signal: j.signal }).catch((e: unknown) => {
        error = e;
        throw e;
      });
    });
    await w.start();
    const id = await enqueue('calls_out');
    await waitFor('the end of the call', async () => left === 1 && (await job(id)).status === 'pending');
    assert.equal((error as Error).message, OVER);
    assert.equal((await job(id)).last_error, OVER);
  } finally {
    service.closeAllConnections();
    service.close();
  }
});

test("at the limit, a handler's query stops by itself, and what it still does with ub.db.transaction is refused", async () => {
  const errors: string[] = [];
  const attempt = (work: Promise<unknown>) => work.then(() => errors.push('none'), (e: Error) => errors.push(e.message));
  const w = worker({ timeoutSeconds: 0.5 }).handle('goes_on', async () => {
    await attempt(db.transaction((sql) => sql`SELECT pg_sleep(30)`));
    await attempt(db.transaction((sql) => sql`SELECT ub.enqueue_job('too_late')`));
  });
  await w.start();
  const id = await enqueue('goes_on');
  await waitFor('the handler', async () => errors.length === 2);
  assert.deepEqual(errors, [OVER, OVER]);
  assert.equal(await sleeping(), 0);
  const [row] = await database.owner`SELECT count(*) AS late FROM ub.jobs WHERE kind = 'too_late'`;
  assert.equal(Number(row!.late), 0);
  await waitFor('the failure', async () => (await job(id)).status === 'pending');
});

test('at the limit, a transaction that waits for something else than a query is undone, and gives its connection back', async () => {
  const pool = database.pool(APP_USER, APP_PASSWORD, 1);
  const small = dbFor(pool);
  try {
    let goOn!: () => Promise<unknown>;
    const w = worker({ concurrency: 1, timeoutSeconds: 0.5 }, small)
      .handle('holds_one', () =>
        small.transaction(async (sql) => {
          goOn = () => sql`SELECT ub.enqueue_job('undone')`;
          await goOn();
          // One inside it, in its savepoint, that never ends.
          await small.transaction(() => new Promise(() => {}));
        }),
      )
      .handle('next_one', () => {});
    const id = await enqueue('holds_one');
    const next = await enqueue('next_one');
    await w.start();
    await waitFor('the next job', async () => (await job(next)).status === 'done');
    assert.deepEqual({ ...(await job(id)) }, { status: 'pending', attempts: 1, last_error: OVER });
    await assert.rejects(goOn());
    const [row] = await database.owner`SELECT count(*) AS n FROM ub.jobs WHERE kind = 'undone'`;
    assert.equal(Number(row!.n), 0);
  } finally {
    await Promise.all(workers.splice(0).map((w) => w.stop()));
    await pool.end({ timeout: 1 });
  }
});

test('a SQL handler has the same limit: stopped, its changes undone, its place free', async () => {
  const project = await createProject(await newUser(), 'as it was');
  await database.owner`DELETE FROM ub.jobs`; // the demo's own jobs
  const w = worker({ concurrency: 1, timeoutSeconds: 0.5 }).handle('next_one', () => {});
  const id = await enqueue('test_never_ends', { id: project.id });
  const next = await enqueue('next_one');
  await w.start();
  await waitFor('the next job', async () => (await job(next)).status === 'done');
  assert.deepEqual({ ...(await job(id)) }, { status: 'pending', attempts: 1, last_error: OVER });
  await waitFor('its query to stop', async () => (await sleeping()) === 0);
  const [row] = await database.owner`SELECT name FROM public.projects WHERE id = ${project.id}`;
  assert.equal(row!.name, 'as it was');
});

test('a job longer than its lease runs once: the lease is extended while it runs', async () => {
  let runs = 0;
  const w = worker({ leaseSeconds: 1 }).handle('long', async () => {
    runs++;
    await new Promise((r) => setTimeout(r, 2500));
  });
  await w.start();
  const id = await enqueue('long');
  await waitFor('the job', async () => ['done', 'failed'].includes((await job(id)).status));
  assert.deepEqual([runs, await job(id)], [1, { status: 'done', attempts: 1, last_error: null }]);
});

test('a job keeps its lease while every connection of the pool is held', async () => {
  const pool = database.pool(APP_USER, APP_PASSWORD, 1);
  try {
    const small = dbFor(pool);
    let runs = 0;
    // One transaction, longer than the lease: nothing is left of the pool.
    const handler = async (on: Db) => {
      runs++;
      await on.asSystem((sql) => sql`SELECT pg_sleep(3)`);
    };
    const options = { concurrency: 1, leaseSeconds: 1 };
    await worker(options, small).handle('holds_all', () => handler(small)).start();
    const id = await enqueue('holds_all');
    await waitFor('the handler', async () => runs === 1);
    await worker(options).handle('holds_all', () => handler(db)).start();
    await waitFor('done', async () => (await job(id)).status === 'done');
    assert.deepEqual([runs, (await job(id)).attempts], [1, 1]);
  } finally {
    await Promise.all(workers.splice(0).map((w) => w.stop()));
    await pool.end();
  }
});

test('no more jobs at once than the concurrency', async () => {
  let running = 0;
  let most = 0;
  let done = 0;
  const w = worker({ concurrency: 3 }).handle('slow', async () => {
    most = Math.max(most, ++running);
    await new Promise((r) => setTimeout(r, 150));
    running--;
    done++;
  });
  await w.start();
  for (let i = 0; i < 10; i++) await enqueue('slow', { i });

  await waitFor('all jobs', async () => done === 10);
  assert.equal(most, 3);
});

test('with two places free, handlers start in claim order even when the urgent job is newer', async () => {
  const ran: string[] = [];
  const run = (j: Job) => void ran.push(j.kind);
  const w = worker({ concurrency: 2 }).handle('notify', run).handle('login_code', run);
  await enqueue('notify');
  await db.asSystem((sql) => sql`SELECT ub.enqueue_job('login_code', urgent => true)`);
  await w.start();
  await waitFor('both jobs', async () => ran.length === 2);
  assert.deepEqual(ran, ['login_code', 'notify']);
});

test('one place: what someone waits for goes first, then the kinds take turns, whatever waited longer', async () => {
  const ran: string[] = [];
  const run = (j: Job) => void ran.push(j.kind);
  const w = worker({ concurrency: 1 }).handle('notify', run).handle('report', run).handle('login_code', run);
  await enqueue('notify');
  await db.asSystem(async (sql) => {
    await sql`SELECT ub.enqueue_job('notify') FROM generate_series(1, 4)`;
    await sql`SELECT ub.enqueue_job('report') FROM generate_series(1, 2)`;
    await sql`SELECT ub.enqueue_job('login_code', urgent => true)`;
  });
  await w.start();
  await waitFor('all of them', async () => ran.length === 8);
  assert.deepEqual(ran, ['login_code', 'notify', 'report', 'notify', 'report', 'notify', 'notify', 'notify']);
});

test('a kind no instance can run waits, and an instance that can runs it', async () => {
  const id = await enqueue('only_elsewhere');
  await worker().start();
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(await job(id), { status: 'pending', attempts: 0, last_error: null });

  let ran = false;
  await worker()
    .handle('only_elsewhere', () => {
      ran = true;
    })
    .start();
  await waitFor('the other instance', async () => (await job(id)).status === 'done');
  assert.ok(ran);
});

test('a kind without a handler is said in the log, once: a typo would wait without a word', async (t) => {
  const warn = t.mock.method(console, 'warn', () => undefined);
  await database.owner`SELECT ub.enqueue_job('send_welcom', run_at => now() - interval '2 minutes') FROM generate_series(1, 2)`;
  const w = worker();
  await w.start();
  await w.warnUnhandled();
  assert.deepEqual(
    warn.mock.calls.map((call) => call.arguments[0]),
    ['Unobase: jobs of kind send_welcom wait: this instance has no handler for them (https://github.com/gridatek/unobase/blob/main/docs/features/jobs.md)'],
  );
});

test('two instances on one queue run each job once', async () => {
  const runs = new Map<number, number>();
  const handler = async (j: Job) => {
    const n = (j.payload as { n: number }).n;
    runs.set(n, (runs.get(n) ?? 0) + 1);
    await new Promise((r) => setTimeout(r, 10));
  };
  // Each instance with its own pool, like two backends.
  for (let i = 0; i < 2; i++) {
    await worker({ concurrency: 3 }, dbFor(database.pool('demo_app', 'demo_app_test', 4)))
      .handle('count', handler)
      .start();
  }
  await db.asSystem(
    (sql) => sql`SELECT ub.enqueue_job('count', jsonb_build_object('n', n)) FROM generate_series(1, 40) n`,
  );

  await waitFor('all jobs', async () => runs.size === 40);
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(
    [...runs.values()].filter((count) => count !== 1),
    [],
  );
});

test('a due schedule creates its job, run as system', async () => {
  const got: Job[] = [];
  const w = worker().handle('tick', (j) => {
    got.push(j);
  });
  await database.owner`SELECT ub.schedule_job('test_tick', '* * * * *', 'tick', '{"from": "schedule"}')`;
  await database.owner`UPDATE ub.schedules SET next_run_at = now() - interval '1 second'`;
  await w.start();

  await waitFor('the scheduled job', async () => got.length === 1);
  assert.deepEqual([got[0]!.runAs, got[0]!.userId, got[0]!.payload], ['system', null, { from: 'schedule' }]);
});

test('stop waits for running jobs, and takes no new ones', async () => {
  let finished = 0;
  const w = worker().handle('slow', async () => {
    await new Promise((r) => setTimeout(r, 300));
    finished++;
  });
  await w.start();
  const first = await enqueue('slow');
  await waitFor('the job to start', async () => (await job(first)).status === 'running');

  await w.stop();
  assert.equal(finished, 1);
  assert.equal((await job(first)).status, 'done');
  const later = await enqueue('slow');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await job(later)).status, 'pending');
});

test('a job stop() does not wait for any longer is taken by another instance when its lease ends', async () => {
  const w = worker({ leaseSeconds: 1, stopTimeoutMs: 50 }).handle('endless', () => new Promise(() => undefined));
  await w.start();
  const id = await enqueue('endless');
  await waitFor('the job to start', async () => (await job(id)).status === 'running');
  await w.stop();

  await worker().handle('endless', () => undefined).start();
  await waitFor('the other instance', async () => (await job(id)).status === 'done');
  assert.equal((await job(id)).attempts, 2);
});

test('old finished jobs are deleted when an instance starts, not only an hour later', async () => {
  const old = await enqueue('old');
  await database.owner`UPDATE ub.jobs SET status = 'done', finished_at = now() - interval '8 days' WHERE id = ${old}`;
  await worker().start();
  await waitFor('the cleanup', async () => (await job(old)) === undefined);
});

test('jobs.concurrency=0: this instance runs nothing', async () => {
  const id = await enqueue('tick');
  let ran = false;
  await worker({ concurrency: 0 })
    .handle('tick', () => {
      ran = true;
    })
    .start();
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(ran, false);
  assert.equal((await job(id)).status, 'pending');
});

test("the builder's handlers go to the feature: jobs({ handlers }), no backend.jobs to reach", async () => {
  const got: Job[] = [];
  const server = await start({
    env: { ...database.env(), port: '0', 'jobs.concurrency': '1' },
    features: [jobs({ handlers: { feature_handler: (j) => void got.push(j) } })],
  });
  try {
    const id = await enqueue('feature_handler', { n: 1 });
    await waitFor('the handler', async () => got.length === 1);
    assert.deepEqual([got[0]!.id, got[0]!.payload], [id, { n: 1 }]);
    await waitFor('the job done', async () => (await job(id)).status === 'done');
  } finally {
    await server.close();
  }
});

test('jobs({ handlers }) refuses an invalid kind when the feature is made, before the backend starts', () => {
  assert.throws(() => jobs({ handlers: { 'Send-Email': () => {} } }), /Invalid job kind: Send-Email/);
});

test('jobs() refuses an option it does not know: ignored, the handlers would never run', () => {
  const options = { handler: { hello: () => {} } } as JobsOptions;
  assert.throws(() => jobs(options), /jobs: unknown option "handler" \(its options: handlers\)/);
});

test("a handler gets ub too, as jobs({ handlers }) gives it: another feature's part without a closure", async () => {
  const got: { kind: string; same: boolean; port: number }[] = [];
  const server = await start({
    env: { ...database.env(), port: '0', 'jobs.concurrency': '1' },
    features: [
      jobs({
        handlers: {
          with_backend: (j, ub) => {
            got.push({ kind: j.kind, same: ub.jobs instanceof JobWorker, port: ub.config.port });
          },
        },
      }),
    ],
  });
  try {
    await enqueue('with_backend');
    await waitFor('the handler', async () => got.length === 1);
    assert.deepEqual(got, [{ kind: 'with_backend', same: true, port: 0 }]);
  } finally {
    await server.close();
  }
});

test('a standalone worker processes jobs without opening an HTTP server', async () => {
  let handled = false;
  const worker = await createUnobase({
    settings: database.env(),
    features: [jobs({ handlers: { standalone: () => { handled = true; } } })],
  });
  try {
    await worker.start();
    await enqueue('standalone');
    await waitFor('the standalone worker', async () => handled);
  } finally {
    await worker.close();
  }
});

test('a rejection without a string representation fails the job and frees the worker', async () => {
  const w = worker({ concurrency: 1 }).handle('invoice', () => { throw Object.create(null); });
  w.handle('next_invoice', () => {});
  const [row] = await database.owner`SELECT ub.enqueue_job('invoice', max_attempts => 1) AS id`;
  const next = await enqueue('next_invoice');
  await w.start();
  await waitFor('the next job', async () => (await job(next)).status === 'done');
  assert.deepEqual(await job(row!.id), {
    status: 'failed', attempts: 1, last_error: 'Job handler failed with an unreadable error',
  });
});
