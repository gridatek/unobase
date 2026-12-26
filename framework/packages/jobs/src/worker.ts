import type { Db } from '@unobase/core';
import { DOCS, logError as log, runAs } from '@unobase/core/internal';

/** The notification `ub.enqueue_job()` sends at commit to wake the workers (it carries no data). */
const JOBS_CHANNEL = 'unobase_jobs';
const KIND = /^[a-z][a-z0-9_]{0,62}$/;

/** Refuses a job kind `ub.enqueue_job()` would refuse: lowercase letters, digits and _, starting with a letter. */
export function checkKind(kind: string): void {
  if (!KIND.test(kind)) {
    throw new Error(`Invalid job kind: ${kind} (lowercase letters, digits and _, starting with a letter)`);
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
}

/**
 * Runs one job: in there, `ub.db.transaction` and `ub`'s functions run as who the job runs as. Throw to fail the attempt
 * (it is retried, unless it is {@link NoRetry}).
 */
export type JobHandler = (job: Job) => Promise<void> | void;

/** Thrown by a handler when another attempt can't work either: the job fails at once, with this message. */
export class NoRetry extends Error {}

export interface JobWorkerOptions {
  /** `jobs.concurrency`: jobs run at the same time. 0: none, and no schedules. */
  concurrency: number;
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
}

/** The job is no longer this attempt's: its lease ended and another instance took it. */
class LeaseLost extends Error {}

/**
 * Runs background jobs on this backend instance, docs/features/jobs.md:
 *
 * - claims due jobs with `ub.claim_jobs()` (SKIP LOCKED: instances never take the same job), up to the concurrency;
 * - woken by `ub.enqueue_job()` at commit (LISTEN), and checks every second for later and retried jobs;
 * - runs a job with its code handler, or else its SQL handler `ub.job_<kind>(jsonb)` (the project's), as the job's identity;
 *   a SQL handler's changes are kept in one transaction with marking the job done;
 * - extends the lease of the jobs it runs, so only those of an instance that stopped are taken again;
 * - creates the jobs of due schedules every 5 seconds, deletes old finished jobs at start and every hour, and says in the
 *   log which kinds wait without a handler.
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
  readonly #running = new Map<Promise<void>, Job>();
  readonly #unhandled = new Set<string>();
  #filling: Promise<void> | undefined;
  #fillAgain = false;
  #started = false;
  #stopped = false;
  #timers: NodeJS.Timeout[] = [];
  #leases: NodeJS.Timeout | undefined;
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

  /** Creates the jobs of due schedules. Returns how many. */
  async enqueueDue(): Promise<number> {
    const [row] = await this.#db.asSystem((sql) => sql<{ n: number }[]>`SELECT ub.enqueue_due_jobs() AS n`);
    return row!.n;
  }

  /** Deletes finished jobs older than the retention. Returns how many. */
  async cleanup(): Promise<number> {
    const [row] = await this.#db.asSystem(
      (sql) => sql<{ n: number }[]>`SELECT ub.cleanup_jobs(${this.#retentionDays}) AS n`,
    );
    return row!.n;
  }

  /** Says in the log, once per kind, which jobs wait for a handler this instance doesn't have (a typo in the kind?). */
  async warnUnhandled(): Promise<void> {
    const kinds = [...this.#handlers.keys(), ...this.#unhandled];
    const rows = await this.#db.asSystem(
      (sql) => sql<{ kind: string }[]>`SELECT kind FROM ub.unhandled_kinds(${kinds}::text[]) AS kind`,
    );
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
    const attempts = jobs.map((job) => job.attempt);
    await this.#db.asSystem(
      (sql) => sql`SELECT ub.extend_jobs(${ids}::bigint[], ${attempts}::integer[], ${this.#leaseSeconds})`,
    );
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
          >`SELECT id, kind, CAST(payload AS text) AS payload, run_as, user_id, attempts, max_attempts
             FROM ub.claim_jobs(${kinds}::text[], ${free}, ${this.#leaseSeconds}) ORDER BY run_at, id`,
      );
      for (const row of rows) {
        const job = this.#job(row);
        const run: Promise<void> = this.#run(job, row.payload).finally(() => {
          this.#running.delete(run);
          this.wake();
        });
        this.#running.set(run, job);
      }
      if (rows.length < free) {
        return;
      }
    }
  }

  async #run(job: Job, payload: string): Promise<void> {
    const handler = this.#handlers.get(job.kind);
    try {
      if (handler) {
        await runAs({ pool: this.#db.sql, state: null, transaction: this.#as(job) }, () => handler(job));
        const [done] = await this.#db.asSystem(
          (sql) => sql<{ ok: boolean }[]>`SELECT ub.finish_job(${job.id}, ${job.attempt}) AS ok`,
        );
        if (!done?.ok) {
          throw new LeaseLost();
        }
      } else {
        await this.#runSql(job, payload);
      }
    } catch (e) {
      if (e instanceof LeaseLost) {
        console.warn(
          `Unobase: job ${job.kind} #${job.id} finished after its lease ended: another instance took it again`,
        );
        return;
      }
      const message = errorText(e);
      const retry = !(e instanceof NoRetry);
      const [failed] = await this.#db
        .asSystem(
          (sql) => sql<{ s: string | null }[]>`SELECT ub.fail_job(${job.id}, ${job.attempt}, ${message}, ${retry}) AS s`,
        )
        .catch((error: unknown) => {
          logError(error);
          return [];
        });
      const next =
        failed?.s !== 'failed'
          ? 'will retry'
          : !retry
            ? 'not retried'
            : job.attempt < job.maxAttempts
              ? 'a newer job with its unique key runs instead'
              : 'no attempt left';
      console.warn(
        `Unobase: job ${job.kind} #${job.id} failed (attempt ${job.attempt} of ${job.maxAttempts}, ${next}): ${message}`,
      );
    }
  }

  /** A SQL handler: its changes and marking the job done, in one transaction as the job's identity. */
  async #runSql(job: Job, payload: string): Promise<void> {
    await this.#as(job)(async (sql) => {
      // The kind matches KIND (checked by the table): a safe identifier.
      // The payload's text through a text parameter: postgres.js would serialize a jsonb one once more.
      await sql.unsafe(`SELECT ub.job_${job.kind}($1::text::jsonb)`, [payload]);
      await sql`RESET ROLE`;
      const [done] = await sql<{ ok: boolean }[]>`SELECT ub.finish_job(${job.id}, ${job.attempt}) AS ok`;
      if (!done?.ok) {
        throw new LeaseLost(); // rolls the handler's changes back
      }
    });
  }

  /** Transactions as the job's identity. */
  #as({ runAs, userId }: Job): Db['transaction'] {
    return (work) => (runAs === 'system' ? this.#db.asSystem(work) : this.#db.asUser(userId, work));
  }

  #job(row: JobRow): Job {
    return {
      id: row.id,
      kind: row.kind,
      payload: JSON.parse(row.payload),
      runAs: row.run_as,
      userId: row.user_id,
      attempt: row.attempts,
      maxAttempts: row.max_attempts,
    };
  }
}

/**
 * A failed job's error, never empty: a connection refused on every address of a host is an
 * AggregateError without a message, e.g. an SMTP server that is down.
 */
function errorText(e: unknown): string {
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

const logError = (e: unknown): void => log('jobs', e);
