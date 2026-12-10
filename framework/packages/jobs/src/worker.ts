import type { Db, TransactionSql } from '@unobase/core';

/** The notification `ub_jobs.enqueue()` sends at commit to wake the workers (it carries no data). */
export const JOBS_CHANNEL = 'unobase_jobs';
const KIND = /^[a-z][a-z0-9_]{0,62}$/;

/** Refuses a job kind `ub_jobs.enqueue()` would refuse: lowercase letters, digits and _, starting with a letter. */
export function checkKind(kind: string): void {
  if (!KIND.test(kind)) {
    throw new Error(`Invalid job kind: ${kind} (lowercase letters, digits and _, starting with a letter)`);
  }
}

/** A job being run, as a handler gets it (docs/features/jobs.md). */
export interface Job {
  readonly id: string;
  readonly kind: string;
  /** The JSON given to `ub_jobs.enqueue()`. */
  readonly payload: unknown;
  /** Who the job runs as: the user who enqueued it, anon, or the application account. */
  readonly runAs: 'user' | 'anon' | 'system';
  /** The user, when `runAs` is `user`. */
  readonly userId: string | null;
  /** This attempt, from 1. */
  readonly attempt: number;
  readonly maxAttempts: number;
  /** Runs SQL as the job's identity, in a transaction: RLS applies as in the request that enqueued it. */
  db<T>(work: (sql: TransactionSql) => Promise<T>): Promise<T>;
}

/** Runs one job. Throw to fail the attempt (it is retried). */
export type JobHandler = (job: Job) => Promise<void> | void;

export interface JobWorkerOptions {
  /** `jobs.concurrency`: jobs run at the same time. 0: none, and no schedules. */
  concurrency: number;
  /** `jobs.retention-days`. */
  retentionDays: number;
  /** How often to look for due jobs without a notification. Default 1 second. */
  pollMs?: number;
  /** How often to create the jobs of due schedules. Default 5 seconds. */
  scheduleMs?: number;
  /** How long a running job belongs to this instance. Default 300 seconds. */
  leaseSeconds?: number;
  /** How long `stop()` waits for running jobs. Default 10 seconds. */
  stopTimeoutMs?: number;
}

interface JobRow {
  id: string;
  kind: string;
  payload: unknown;
  run_as: 'user' | 'anon' | 'system';
  user_id: string | null;
  attempts: number;
  max_attempts: number;
}

/** The job is no longer this attempt's: its lease ended and another instance took it. */
class LeaseLost extends Error {}

/**
 * Runs background jobs on this backend instance, docs/features/jobs.md:
 *
 * - claims due jobs with `ub_jobs.claim()` (SKIP LOCKED: instances never take the same job), up to the concurrency;
 * - woken by `ub_jobs.enqueue()` at commit (LISTEN), and checks every second for later and retried jobs;
 * - runs a job with its code handler, or else its SQL handler `protected.job_<kind>(jsonb)` (the project's), as the job's identity;
 *   a SQL handler's changes are kept in one transaction with marking the job done;
 * - creates the jobs of due schedules every 5 seconds, and deletes old finished jobs every hour.
 */
export class JobWorker {
  readonly #db: Db;
  readonly #concurrency: number;
  readonly #retentionDays: number;
  readonly #pollMs: number;
  readonly #scheduleMs: number;
  readonly #leaseSeconds: number;
  readonly #stopTimeoutMs: number;
  readonly #handlers = new Map<string, JobHandler>();
  readonly #running = new Set<Promise<void>>();
  #filling: Promise<void> | undefined;
  #fillAgain = false;
  #started = false;
  #stopped = false;
  #enabled = false;
  #timers: NodeJS.Timeout[] = [];
  #unlisten: (() => Promise<void>) | undefined;

  constructor(db: Db, options: JobWorkerOptions) {
    this.#db = db;
    this.#concurrency = options.concurrency;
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

  /** False when the database has no `ub_jobs.jobs` table (no jobs migration). */
  get enabled(): boolean {
    return this.#enabled;
  }

  /** The jobs running now on this instance. */
  get runningCount(): number {
    return this.#running.size;
  }

  async start(): Promise<void> {
    this.#started = true;
    const [found] = await this.#db.sql<{ ok: boolean }[]>`SELECT to_regclass('ub_jobs.jobs') IS NOT NULL AS ok`;
    if (!found?.ok) {
      console.warn('Unobase: jobs are off: no ub_jobs.jobs table (see docs/features/jobs.md)');
      return;
    }
    this.#enabled = true;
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
    this.#timers.push(setInterval(() => this.wake(), this.#pollMs));
    this.#timers.push(setInterval(() => void this.enqueueDue().catch(logError), this.#scheduleMs));
    this.#timers.push(setInterval(() => void this.cleanup().catch(logError), 60 * 60 * 1000));
    for (const timer of this.#timers) {
      timer.unref();
    }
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
    await this.#unlisten?.().catch(() => undefined);
    this.#unlisten = undefined;
    await this.#filling;
    if (this.#running.size > 0) {
      let timeout: NodeJS.Timeout | undefined;
      await Promise.race([
        Promise.allSettled([...this.#running]),
        new Promise((resolve) => (timeout = setTimeout(resolve, this.#stopTimeoutMs))),
      ]);
      clearTimeout(timeout);
    }
  }

  /** Looks for due jobs now, filling the free slots. */
  wake(): void {
    if (!this.#enabled || this.#stopped || this.#concurrency === 0) {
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

  /** Creates the jobs of due schedules. Returns how many. */
  async enqueueDue(): Promise<number> {
    const [row] = await this.#db.asSystem((sql) => sql<{ n: number }[]>`SELECT ub_jobs.enqueue_due() AS n`);
    return row!.n;
  }

  /** Deletes finished jobs older than the retention. Returns how many. */
  async cleanup(): Promise<number> {
    const [row] = await this.#db.asSystem(
      (sql) => sql<{ n: number }[]>`SELECT ub_jobs.cleanup(${this.#retentionDays}) AS n`,
    );
    return row!.n;
  }

  async #fill(): Promise<void> {
    while (!this.#stopped) {
      const free = this.#concurrency - this.#running.size;
      if (free <= 0) {
        return;
      }
      const kinds = [...this.#handlers.keys()];
      const rows = await this.#db.asSystem(
        (sql) =>
          sql<
            JobRow[]
          >`SELECT * FROM ub_jobs.claim(${kinds}::text[], ${free}, ${this.#leaseSeconds}) ORDER BY run_at, id`,
      );
      for (const row of rows) {
        const run: Promise<void> = this.#run(row).finally(() => {
          this.#running.delete(run);
          this.wake();
        });
        this.#running.add(run);
      }
      if (rows.length < free) {
        return;
      }
    }
  }

  async #run(row: JobRow): Promise<void> {
    const job = this.#job(row);
    const handler = this.#handlers.get(row.kind);
    try {
      if (handler) {
        await handler(job);
        const [done] = await this.#db.asSystem(
          (sql) => sql<{ ok: boolean }[]>`SELECT ub_jobs.finish(${job.id}, ${job.attempt}) AS ok`,
        );
        if (!done?.ok) {
          throw new LeaseLost();
        }
      } else {
        await this.#runSql(job);
      }
    } catch (e) {
      if (e instanceof LeaseLost) {
        console.warn(
          `Unobase: job ${job.kind} #${job.id} finished after its lease ended: another instance took it again`,
        );
        return;
      }
      const message = errorText(e);
      const [failed] = await this.#db
        .asSystem((sql) => sql<{ s: string | null }[]>`SELECT ub_jobs.fail(${job.id}, ${job.attempt}, ${message}) AS s`)
        .catch((error: unknown) => {
          logError(error);
          return [];
        });
      const next = failed?.s === 'failed' ? 'no attempt left' : 'will retry';
      console.warn(
        `Unobase: job ${job.kind} #${job.id} failed (attempt ${job.attempt} of ${job.maxAttempts}, ${next}): ${message}`,
      );
    }
  }

  /** A SQL handler: its changes and marking the job done, in one transaction as the job's identity. */
  async #runSql(job: Job): Promise<void> {
    await job.db(async (sql) => {
      // The kind matches KIND (checked by the table): a safe identifier.
      // The payload as is: postgres.js serializes jsonb parameters itself.
      await sql.unsafe(`SELECT protected.job_${job.kind}($1::jsonb)`, [job.payload as never]);
      await sql`RESET ROLE`;
      const [done] = await sql<{ ok: boolean }[]>`SELECT ub_jobs.finish(${job.id}, ${job.attempt}) AS ok`;
      if (!done?.ok) {
        throw new LeaseLost(); // rolls the handler's changes back
      }
    });
  }

  #job(row: JobRow): Job {
    const db = this.#db;
    return {
      id: row.id,
      kind: row.kind,
      payload: row.payload,
      runAs: row.run_as,
      userId: row.user_id,
      attempt: row.attempts,
      maxAttempts: row.max_attempts,
      db: (work) => (row.run_as === 'system' ? db.asSystem(work) : db.asUser(row.user_id, work)),
    };
  }
}

/**
 * A failed job's error, never empty: a connection refused on every address of a host is an
 * AggregateError without a message, e.g. an SMTP server that is down.
 */
export function errorText(e: unknown): string {
  if (e instanceof AggregateError && !e.message) {
    const inner = e.errors.map(errorText).filter((text, i, all) => all.indexOf(text) === i);
    if (inner.length > 0) return inner.join('; ');
  }
  if (e instanceof Error) {
    const code = (e as { code?: unknown }).code;
    return e.message || (typeof code === 'string' ? code : '') || e.name;
  }
  return String(e);
}

function logError(e: unknown): void {
  console.error('Unobase: jobs:', e);
}
