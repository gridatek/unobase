import type { Db } from '@unobase/core';
import { DOCS, logError as log, observe, runAs, type Sql, traceJob } from '@unobase/core/internal';

/** The notification `ub.enqueue_job()` sends at commit to wake the workers (it carries no data). */
const JOBS_CHANNEL = 'unobase_jobs';
const KIND = /^[a-z][a-z0-9_]{0,58}$/;

/** Refuses a job kind `ub.enqueue_job()` would refuse. */
export function checkKind(kind: string): void {
  if (!KIND.test(kind)) {
    throw new Error(`Invalid job kind: ${kind} (at most 59 lowercase letters, digits and _, starting with a letter)`);
  }
}

/** A job being run, as a handler gets it (docs/features/jobs.md). */
export interface Job {
  readonly id: number;
  readonly kind: string;
  /** The JSON given to `ub.enqueue_job()`. */
  readonly payload: unknown;
  /** Who the job runs as: the user who enqueued it, an anonymous visitor, or the application account. */
  readonly runAs: 'user' | 'anonymous' | 'system';
  /** The user, when `runAs` is `user`. */
  readonly userId: string | null;
  /** This attempt, from 1. */
  readonly attempt: number;
  readonly maxAttempts: number;
  /** Aborts at the attempt's time limit (`jobs.timeout-seconds`): give it to what the handler calls, `fetch(url, { signal: job.signal })`. */
  readonly signal: AbortSignal;
}

/**
 * Runs one job: in there, `ub.db.transaction` and `ub`'s functions run as who the job runs as. Throw to fail the attempt
 * (it is retried, unless it is {@link NoRetry}).
 */
export type JobHandler = (job: Job) => Promise<void> | void;

/** Thrown by a handler when another attempt can't work either: the job fails at once, with this message. */
export class NoRetry extends Error {}

/** Its attempt took longer than `jobs.timeout-seconds`. Why `job.signal` aborts. */
class JobTimeout extends Error {}

export interface JobWorkerOptions {
  /** `jobs.concurrency`: jobs run at the same time. 0: none, and no schedules. */
  concurrency: number;
  /** `jobs.timeout-seconds`: how long an attempt may take. */
  timeoutSeconds: number;
  /** `jobs.retention-days`. */
  retentionDays: number;
  /** How often to look for due jobs without a notification. Default 1 second. */
  pollMs?: number;
  /** How often to create the jobs of due schedules. Default 5 seconds. */
  scheduleMs?: number;
  /** How long a running job belongs to this instance, extended while it runs. Default 300 seconds. */
  leaseSeconds?: number;
  /** How long `stop()` waits for running jobs. Default 10 seconds. */
  stopTimeoutMs?: number;
}

interface JobRow {
  id: number;
  kind: string;
  /** Its JSON, as PostgreSQL has it: JavaScript rounds big numbers. */
  payload: string;
  run_as: 'user' | 'anonymous' | 'system';
  user_id: string | null;
  attempts: number;
  max_attempts: number;
  /** Whose the job is: another instance that takes it has the next one. */
  claims: number;
}

/** The job is no longer this claim's: its lease ended. */
class LeaseLost extends Error {}

/**
 * Runs background jobs on this backend instance, docs/features/jobs.md:
 *
 * - claims due jobs with `ub.claim_jobs()` (SKIP LOCKED: instances never take the same job), up to the concurrency;
 * - woken by `ub.enqueue_job()` at commit (LISTEN), and checks every second for later and retried jobs;
 * - runs a job with its code handler, or else its SQL handler `ub.job_<kind>(jsonb)` (the project's), as the job's identity;
 *   a SQL handler's changes are kept in one transaction with marking the job done;
 * - extends the lease of the jobs it runs, so only those of an instance that stopped are taken again;
 * - stops an attempt at its time limit: it failed, and its place is free, even when its handler goes on;
 * - creates the jobs of due schedules every 5 seconds, deletes old finished jobs at start and every hour, and says in the
 *   log which kinds wait without a handler.
 */
export class JobWorker {
  readonly #db: Db;
  readonly #leaseConnection: Sql;
  readonly #concurrency: number;
  readonly #timeoutSeconds: number;
  readonly #retentionDays: number;
  readonly #pollMs: number;
  readonly #scheduleMs: number;
  readonly #leaseSeconds: number;
  readonly #stopTimeoutMs: number;
  readonly #handlers = new Map<string, JobHandler>();
  readonly #running = new Map<Promise<void>, JobRow>();
  /** The kinds it took jobs of, the last one at the end: another kind that waits goes first. */
  #recent: string[] = [];
  readonly #unhandled = new Set<string>();
  #filling: Promise<void> | undefined;
  #fillAgain = false;
  #started = false;
  #stopped = false;
  #timers: NodeJS.Timeout[] = [];
  #leases: NodeJS.Timeout | undefined;
  #unlisten: (() => Promise<void>) | undefined;
  #unobserve: (() => void) | undefined;

  /** `leases`: a connection of its own. When the handlers hold the whole pool, their jobs stay this instance's. Closed by `stop()`. */
  constructor(db: Db, leases: Sql, options: JobWorkerOptions) {
    this.#db = db;
    this.#leaseConnection = leases;
    this.#concurrency = options.concurrency;
    this.#timeoutSeconds = options.timeoutSeconds;
    this.#retentionDays = options.retentionDays;
    this.#pollMs = options.pollMs ?? 1000;
    this.#scheduleMs = options.scheduleMs ?? 5000;
    this.#leaseSeconds = options.leaseSeconds ?? 300;
    this.#stopTimeoutMs = options.stopTimeoutMs ?? 10_000;
  }

  /** Registers the code handler of a kind of job (it wins over a SQL handler of the same name). Before `start()`. */
  handle(kind: string, handler: JobHandler): this {
    checkKind(kind);
    if (this.#handlers.has(kind)) {
      throw new Error(`A handler for the job kind ${kind} is already registered`);
    }
    if (this.#started) {
      throw new Error('Job handlers must be registered before the worker starts');
    }
    this.#handlers.set(kind, handler);
    return this;
  }

  async start(): Promise<void> {
    this.#started = true;
    if (this.#concurrency === 0) {
      console.log('Unobase: jobs: this instance runs none (jobs.concurrency=0)');
      return;
    }
    const listener = await this.#db.sql.listen(
      JOBS_CHANNEL,
      () => this.wake(),
      // Also called after the dedicated connection reconnects.
      () => this.wake(),
    );
    this.#unlisten = () => listener.unlisten();
    this.#unobserve = observe('unobase.jobs.waiting', '{job}', 'Jobs that are due and nobody runs', () => this.waiting());
    this.#timers.push(setInterval(() => this.wake(), this.#pollMs));
    this.#timers.push(setInterval(() => void this.enqueueDue().catch(logError), this.#scheduleMs));
    const cleanup = () => void this.cleanup().catch(logError);
    cleanup();
    this.#timers.push(setInterval(cleanup, 60 * 60 * 1000));
    this.#timers.push(setInterval(() => void this.warnUnhandled().catch(logError), 60 * 1000));
    this.#leases = setInterval(() => void this.#extendLeases().catch(logError), (this.#leaseSeconds * 1000) / 3);
    for (const timer of [...this.#timers, this.#leases]) {
      timer.unref();
    }
    await this.warnUnhandled().catch(logError);
    await this.enqueueDue().catch(logError);
    this.wake();
  }

  /** Stops taking jobs, and waits for running ones (at most `stopTimeoutMs`; then their lease lets others retry). */
  async stop(): Promise<void> {
    this.#stopped = true;
    for (const timer of this.#timers) {
      clearInterval(timer);
    }
    this.#timers = [];
    this.#unobserve?.();
    await this.#unlisten?.().catch(() => undefined);
    this.#unlisten = undefined;
    await this.#filling;
    if (this.#running.size > 0) {
      let timeout: NodeJS.Timeout | undefined;
      await Promise.race([
        Promise.allSettled([...this.#running.keys()]),
        new Promise((resolve) => (timeout = setTimeout(resolve, this.#stopTimeoutMs))),
      ]);
      clearTimeout(timeout);
    }
    clearInterval(this.#leases);
    await this.#leaseConnection.end({ timeout: 1 });
  }

  /** Looks for due jobs now, filling the free slots. */
  wake(): void {
    if (this.#stopped) {
      return;
    }
    if (this.#filling) {
      this.#fillAgain = true;
      return;
    }
    this.#filling = this.#fill()
      .catch(logError)
      .finally(() => {
        this.#filling = undefined;
        if (this.#fillAgain) {
          this.#fillAgain = false;
          this.wake();
        }
      });
  }

  // Each bookkeeping call is a single atomic statement. Only handlers need the caller's transaction settings.
  /** Creates the jobs of due schedules. Returns how many. */
  async enqueueDue(): Promise<number> {
    const [row] = await this.#db.sql<{ n: number }[]>`SELECT ub.enqueue_due_jobs() AS n`;
    return row!.n;
  }

  /** How many jobs are due that no instance has taken: more and more when the workers don't follow. */
  async waiting(): Promise<number> {
    const [row] = await this.#db.sql<{ n: number }[]>`
      SELECT CAST(count(*) AS integer) AS n FROM ub.jobs WHERE status = 'pending' AND run_at <= now()`;
    return row!.n;
  }

  /** Deletes finished jobs older than the retention. Returns how many. */
  async cleanup(): Promise<number> {
    const [row] = await this.#db.sql<{ n: number }[]>`SELECT ub.cleanup_jobs(${this.#retentionDays}) AS n`;
    return row!.n;
  }

  /** Says in the log, once per kind, which jobs wait for a handler this instance doesn't have (a typo in the kind?). */
  async warnUnhandled(): Promise<void> {
    const kinds = [...this.#handlers.keys(), ...this.#unhandled];
    const rows = await this.#db.sql<{ kind: string }[]>`SELECT kind FROM ub.unhandled_kinds(${kinds}::text[]) AS kind`;
    for (const { kind } of rows) {
      this.#unhandled.add(kind);
      console.warn(`Unobase: jobs of kind ${kind} wait: this instance has no handler for them (${DOCS}/features/jobs.md)`);
    }
  }

  /** The jobs running here stay this instance's, however long they take. */
  async #extendLeases(): Promise<void> {
    const jobs = [...this.#running.values()];
    if (jobs.length === 0) return;
    const ids = jobs.map((job) => job.id);
    const claims = jobs.map((job) => job.claims);
    await this.#leaseConnection`SELECT ub.extend_jobs(${ids}::bigint[], ${claims}::integer[], ${this.#leaseSeconds})`;
  }

  async #fill(): Promise<void> {
    while (!this.#stopped) {
      const free = this.#concurrency - this.#running.size;
      if (free <= 0) {
        return;
      }
      const kinds = [...this.#handlers.keys()];
      const rows = await this.#db.sql<JobRow[]>`
        SELECT id, kind, CAST(payload AS text) AS payload, run_as, user_id, attempts, max_attempts, claims
        FROM ub.claim_jobs(${kinds}::text[], ${free}, ${this.#leaseSeconds}, ${this.#recent}::text[])
        WITH ORDINALITY ORDER BY ordinality`;
      for (const row of rows) {
        this.#recent = [...this.#recent.filter((kind) => kind !== row.kind), row.kind];
        const run: Promise<void> = this.#run(row).catch(logError).finally(() => {
          this.#running.delete(run);
          this.wake();
        });
        this.#running.set(run, row);
      }
      if (rows.length < free) {
        return;
      }
    }
  }

  async #run(row: JobRow): Promise<void> {
    const over = new AbortController();
    const job = this.#job(row, over.signal);
    const handler = this.#handlers.get(job.kind);
    try {
      await traceJob(job, async () => {
        if (!handler) return this.#inTime(over, () => this.#runSql(job, row));
        await this.#inTime(over, () => runAs({ pool: this.#db.sql, state: null, transaction: this.#as(job) }, () => handler(job)));
        const [done] = await this.#db.sql<{ ok: boolean }[]>`SELECT ub.finish_job(${job.id}, ${row.claims}) AS ok`;
        if (!done?.ok) {
          throw new LeaseLost();
        }
      });
    } catch (e) {
      if (e instanceof LeaseLost) {
        console.warn(
          `Unobase: job ${job.kind} #${job.id} finished after its lease ended: that run doesn't count`,
        );
        return;
      }
      const message = errorText(e);
      const [failed] = await this.#db.sql<{ next: string | null }[]>`
        SELECT ub.fail_job(${job.id}, ${row.claims}, ${message}, ${!(e instanceof NoRetry)}) AS next`
        .catch((error: unknown) => {
          logError(error);
          return [{ next: 'taken again when its lease ends' }];
        });
      console.warn(
        `Unobase: job ${job.kind} #${job.id} failed (attempt ${job.attempt} of ${job.maxAttempts}, ${failed?.next ?? 'its lease had ended'}): ${message}`,
      );
    }
  }

  /** The work, until its time limit: then `over` aborts, and the attempt fails, even when the work goes on. */
  async #inTime(over: AbortController, work: () => Promise<void> | void): Promise<void> {
    const seconds = this.#timeoutSeconds;
    const timer = setTimeout(
      () => over.abort(new JobTimeout(`Stopped after ${seconds} s, its time limit (jobs.timeout-seconds)`)),
      seconds * 1000,
    ).unref();
    try {
      await untilAborted(over.signal, work);
    } finally {
      clearTimeout(timer);
    }
  }

  /** A SQL handler: its changes and marking the job done, in one transaction as the job's identity. */
  async #runSql(job: Job, { payload, claims }: JobRow): Promise<void> {
    await this.#as(job)(async (sql) => {
      // The kind matches KIND (checked by the table): a safe identifier.
      // The payload's text through a text parameter: postgres.js would serialize a jsonb one once more.
      await sql.unsafe(`SELECT ub.job_${job.kind}($1::text::jsonb)`, [payload]);
      await sql`RESET ROLE`;
      const [done] = await sql<{ ok: boolean }[]>`SELECT ub.finish_job(${job.id}, ${claims}) AS ok`;
      if (!done?.ok) {
        throw new LeaseLost(); // rolls the handler's changes back
      }
    });
  }

  /** Transactions as the job's identity. At its time limit, those in progress are undone, and no other starts. */
  #as({ runAs, userId, signal }: Job): Db['transaction'] {
    return async (work) => {
      // The signal stops their queries. One that waits for something else would keep its connection.
      const inTime: typeof work = (sql) => untilAborted(signal, () => work(sql));
      try {
        return await (runAs === 'system' ? this.#db.asSystem(inTime, { signal }) : this.#db.asUser(userId, inTime, { signal }));
      } catch (e) {
        throw signal.aborted ? signal.reason : e;
      }
    };
  }

  #job(row: JobRow, signal: AbortSignal): Job {
    return {
      id: row.id,
      kind: row.kind,
      payload: JSON.parse(row.payload),
      runAs: row.run_as,
      userId: row.user_id,
      attempt: row.attempts,
      maxAttempts: row.max_attempts,
      signal,
    };
  }
}

/** What the work gives, or the signal's reason as soon as it aborts, even when the work goes on. */
async function untilAborted<T>(signal: AbortSignal, work: () => Promise<T> | T): Promise<T> {
  signal.throwIfAborted();
  const { promise: aborted, reject } = Promise.withResolvers<never>();
  const stop = () => reject(signal.reason);
  signal.addEventListener('abort', stop);
  try {
    return await Promise.race([work(), aborted]);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

/**
 * A failed job's error, never empty: a connection refused on every address of a host is an
 * AggregateError without a message, e.g. an SMTP server that is down.
 */
function errorText(e: unknown, depth = 0): string {
  try {
    if (e instanceof AggregateError && !e.message && depth < 5) {
      const inner = new Set(e.errors.map((cause) => errorText(cause, depth + 1)));
      if (inner.size) return [...inner].join('; ');
    }
    if (e instanceof Error) {
      const code = (e as { code?: unknown }).code;
      return e.message || (typeof code === 'string' ? code : '') || e.name;
    }
    return String(e);
  } catch {
    // A handler can reject with any value, even a dictionary without a toString method.
    return 'Job handler failed with an unreadable error';
  }
}

const logError = (e: unknown): void => log('jobs', e);
