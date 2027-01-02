import { AsyncLocalStorage } from 'node:async_hooks';

import type { Db, Sql } from './db.ts';
import type { RequestState } from './http/context.ts';

/** A request or a job, while its code runs: what `ub` answers for. */
export interface Running {
  /** The backend's pool: several backends may run in one process. */
  pool: Sql;
  /** Who is calling. Null: a job, which keeps its user's id and no session. */
  state: RequestState | null;
  /** A transaction as the request's caller, or as who the job runs as. */
  transaction: Db['transaction'];
}

const running = new AsyncLocalStorage<Running>();

/** Runs a request's or a job's code: `ub` answers for it, in everything that code calls and awaits. */
export function runAs<T>(what: Running, work: () => T): T {
  return running.run(what, work);
}

/** The number of the request being answered, if any: a job, a script and a realtime message have none. */
export function currentRequestId(pool?: Sql): string | undefined {
  const now = running.getStore();
  return pool && now?.pool !== pool ? undefined : now?.state?.requestId;
}

/** For a line in the log, which can be written anywhere: `(request 6f1b2f3e9a04)`, or nothing. */
export function ofRequest(): string {
  const id = currentRequestId();
  return id === undefined ? '' : ` (request ${id})`;
}

/** What is running, or an error that says who asks (`ub.sendEmail()`): there is none in a script, or at startup. */
export function whatRuns(asks: string, pool: Sql): Running {
  const now = running.getStore();
  if (now?.pool !== pool) {
    throw new Error(
      `Unobase: ${asks} outside a request and a job: nobody is calling. Inside ub.db.asSystem(), it runs as the application`,
    );
  }
  return now;
}

/** Who calls the request being answered, of any backend (`roleGuard` isn't given one). */
export function requestState(asks: string, pool?: Sql): RequestState {
  const now = running.getStore();
  if (!now || (pool && now.pool !== pool)) throw new Error(`Unobase: ${asks} outside a request: nobody is calling`);
  if (!now.state) throw new Error(`Unobase: ${asks} in a job: it has no session, only who it runs as (job.userId)`);
  return now.state;
}
