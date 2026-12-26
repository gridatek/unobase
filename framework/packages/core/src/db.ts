import { AsyncLocalStorage } from 'node:async_hooks';

import postgres from 'postgres';

import type { UnobaseConfig } from './config.ts';
import { DOCS } from './docs.ts';
import { ApiError } from './errors.ts';
import { CONNECTION_WAIT_SECONDS, warnSeldom } from './log.ts';

/** The values a query takes and gives besides postgres.js' own (`TYPES`, docs/database/types.md). */
type Types = {
  instant: Temporal.Instant;
  dateTime: Temporal.PlainDateTime;
  date: Temporal.PlainDate;
  time: Temporal.PlainTime;
  duration: Temporal.Duration;
  bigint: number;
};

export type Sql = postgres.Sql<Types>;
export type TransactionSql = postgres.TransactionSql<Types>;
/** A pool with postgres.js' own types (Date, bigint as text): {@link createDriverPool}'s. */
export type DriverSql = postgres.Sql;

/**
 * Runs database work with the right identity.
 *
 * - {@link Db.asUser}: inside a transaction with the role `ub_caller`, and `app.user_id` set when logged in,
 *   so row-level security applies; `app.two_factor` when the session passed a second step (docs/auth/two-factor.md).
 * - {@link Db.asSystem}: as the application's own database account, without a user. Explicit opt-in.
 *
 * Settings are transaction-local: they are wiped at commit or rollback, before the connection returns to the pool.
 *
 * One of them inside another is part of it, for the same caller (a service that calls another one): they are kept or
 * undone together. For another caller it is refused: it would hold a connection while waiting for a second one, and
 * once every connection waits, the backend is stuck for good.
 */
/** What SQL knows of the request's session, besides its user; and the limits of its queries. */
export interface AsUserOptions {
  /** The session passed a second step, for `ub.two_factor()` (docs/auth/two-factor.md). */
  twoFactor?: boolean;
  /**
   * External mode (docs/auth/external-auth.md): the token's roles, for `ub.has_role()` and `ub.roles()`
   * (`app.roles`, a JSON array). Null or absent: the roles of `ub.users`.
   */
  roles?: readonly string[] | null;
  /** Once it aborts, the query in progress is stopped, and work still waiting for a connection doesn't start. */
  signal?: AbortSignal;
  /** How long each query may run, in seconds: past it, PostgreSQL stops it (57014). None: no limit. */
  timeoutSeconds?: number;
  /** What it is for (`GET /api/orders`): named in the log when it holds its connection for more than 2 seconds. */
  name?: string;
}

export interface Db {
  /** The connection pool (application account). */
  readonly sql: Sql;
  /**
   * Runs `work` as the given user (an anonymous visitor if `userId` is null), with what SQL knows of the request's session
   * ({@link AsUserOptions}; request.db.transaction supplies them automatically).
   */
  asUser<T>(userId: string | null, work: (sql: TransactionSql) => Promise<T>, options?: AsUserOptions): Promise<T>;
  /** Runs `work` as the application's database account, with no user. Use deliberately. */
  asSystem<T>(work: (sql: TransactionSql) => Promise<T>, options?: Pick<AsUserOptions, 'signal' | 'timeoutSeconds' | 'name'>): Promise<T>;
  /** Closes the pool, waiting for running queries. */
  close(): Promise<void>;
}

/** A bigint as a number, or an error past 2^53: never a wrong number. */
function safeNumber(text: string): number {
  const n = Number(text);
  if (!Number.isSafeInteger(n)) {
    throw new RangeError(`${text} is past 2^53: a number can't hold it exactly. Cast it to text in SQL`);
  }
  return n;
}

/**
 * A date or time's text from PostgreSQL, as Temporal reads it: a year before 1 (`0044-03-15 BC`: year -43, as ISO 8601
 * counts) or past 9999 (`10000-01-01`) in ISO's extended form (`-000043`, `+010000`). Infinity has no Temporal value.
 */
function isoYears(text: string): string {
  if (text === 'infinity' || text === '-infinity') {
    throw new RangeError(`${text}: no Temporal value is infinite. Use NULL, or cast it to text in SQL`);
  }
  const match = /^(\d{4,})(.*?)( BC)?$/.exec(text);
  if (!match) return text;
  const year = match[3] ? 1 - Number(match[1]) : Number(match[1]);
  const written = year >= 0 && year <= 9999 ? String(year).padStart(4, '0') : `${year < 0 ? '-' : '+'}${String(Math.abs(year)).padStart(6, '0')}`;
  return written + match[2];
}

/** A date or time's ISO text, as PostgreSQL reads it: an extended year (`-000043`, `+010000`) its way (`0044 … BC`). */
function pgYears(text: string): string {
  const match = /^([+-]\d{6}|\d{4})(.*)$/.exec(text);
  if (!match) return text;
  const year = Number(match[1]);
  return year >= 1 ? String(year).padStart(4, '0') + match[2] : `${String(1 - year).padStart(4, '0')}${match[2]} BC`;
}

/** A Temporal date or time, or a Date, as a parameter: its ISO text, which PostgreSQL reads. */
const isoText = (value: unknown): string => pgYears(value instanceof Date ? value.toISOString() : String(value));

/** Parses with Temporal; a value past its range (years beyond ±271821) says so, any other its reason. */
function temporal<T>(from: (text: string) => T): (text: string) => T {
  return (text) => {
    const iso = isoYears(text);
    try {
      return from(iso);
    } catch (error) {
      const year = /^[+-]?(\d+)-/.exec(iso);
      if (year && Number(year[1]) > 271_820) {
        throw new RangeError(`${text}: past Temporal's range. Cast it to text in SQL`);
      }
      throw new RangeError(`${text}: Temporal can't read it (${(error as Error).message})`);
    }
  };
}

/**
 * An interval (IntervalStyle iso_8601) as a Temporal.Duration. PostgreSQL signs each part (`P-1DT-2H`), Temporal the
 * whole (`-P1DT2H`); parts of different signs (`P1DT-2H`) no duration holds.
 */
function duration(text: string): Temporal.Duration {
  const parts = text.match(/-?\d+(?:\.\d+)?[YMWDHS]/g) ?? [];
  const negative = parts.filter((part) => part.startsWith('-')).length;
  if (negative === 0) return Temporal.Duration.from(text);
  if (negative === parts.length) return Temporal.Duration.from('-' + text.replaceAll('-', ''));
  throw new RangeError(
    `interval ${text}: its parts have different signs, which no Temporal.Duration holds. Cast it to text in SQL`,
  );
}

/** A Temporal.Duration as a parameter: PostgreSQL reads a negative one with each part signed (`PT-2H`, not `-PT2H`). */
function intervalText(value: unknown): string {
  if (!(value instanceof Temporal.Duration) || value.sign >= 0) return String(value);
  return value.negated().toString().replace(/(\d+(?:\.\d+)?)([YMWDHS])/g, '-$1$2');
}

/**
 * The project's values in JavaScript (docs/database/types.md), the same as in the frontend: dates and times are Temporal
 * values (interval: with IntervalStyle iso_8601), bigint a number (an error past 2^53), numeric a string (postgres.js'
 * own: exact). Temporal values are parameters as they are (their ISO text); a Date still is one.
 */
const TYPES = {
  instant: { to: 1184, from: [1184], serialize: isoText, parse: temporal((text) => Temporal.Instant.from(text)) },
  dateTime: { to: 1114, from: [1114], serialize: isoText, parse: temporal((text) => Temporal.PlainDateTime.from(text)) },
  date: { to: 1082, from: [1082], serialize: isoText, parse: temporal((text) => Temporal.PlainDate.from(text)) },
  time: { to: 1083, from: [1083], serialize: isoText, parse: temporal((text) => Temporal.PlainTime.from(text)) },
  duration: { to: 1186, from: [1186], serialize: intervalText, parse: duration },
  bigint: { to: 20, from: [20], serialize: (value: unknown) => String(value), parse: safeNumber },
};

/**
 * postgres.js' options for these values: every pool of the project's database (and the tests') takes them. The
 * connection asks for ISO text, whatever the database's or role's DateStyle and IntervalStyle.
 */
export const TYPE_OPTIONS = { types: TYPES, connection: { DateStyle: 'ISO, MDY', IntervalStyle: 'iso_8601' } };

/** postgres.js' options for the project's database: the connection, the pool's size, and how many connections. */
function connection(config: UnobaseConfig['db']) {
  return {
    host: config.host,
    port: config.port,
    database: config.name,
    username: config.user,
    password: config.password,
    max: config.poolMax,
    // Seconds: a call waits so long for a connection when every one is held, and a lost database is tried again so often.
    queue_timeout: CONNECTION_WAIT_SECONDS,
    // Sooner than the wait ends: a call without a database is told so, not that every connection is held.
    connect_timeout: CONNECTION_WAIT_SECONDS / 2,
    backoff: (failures: number) => Math.min(3 ** failures / 100, 2),
    // db.ssl: verify-full checks the server's certificate against the system's authorities; require only encrypts.
    ...(config.ssl === 'disable' ? {} : { ssl: config.ssl === 'verify-full' ? ('verify-full' as const) : ('require' as const) }),
  };
}

export function createDb(config: UnobaseConfig['db']): Db {
  const sql = postgres({
    ...connection(config),
    types: TYPE_OPTIONS.types,
    connection: { ...TYPE_OPTIONS.connection, application_name: 'unobase' },
  });
  return dbFor(sql);
}

/**
 * A pool with postgres.js' own types (Date, bigint as text), for a library that expects them: Better Auth (the auth
 * feature). Its own connections, up to db.pool-size, opened when used.
 */
export function createDriverPool(config: UnobaseConfig['db']): DriverSql {
  return postgres({ ...connection(config), connection: { application_name: 'unobase-auth' } });
}

/** One connection of its own, for the health check: the database answers, when every other is held by a call. */
export function createHealthPool(config: UnobaseConfig['db']): DriverSql {
  return postgres({ ...connection(config), max: 1, connection: { application_name: 'unobase-health' } });
}

/** Holding a connection longer than this is said in the log, for a call. */
const SLOW_SECONDS = 2;

/** The transaction that the running code is in: whose it is, and the last one started inside it. */
interface OpenTransaction {
  sql: TransactionSql;
  caller: string;
  last: Promise<unknown>;
  state: 'open' | 'done' | 'failed';
}

type Work<T> = (sql: TransactionSql) => Promise<T>;

/** Wraps an existing pool (for example one created by tests). */
export function dbFor(sql: Sql): Db {
  const current = new AsyncLocalStorage<OpenTransaction>();

  const run = async <T>(tx: TransactionSql, caller: string, work: Work<T>): Promise<T> => {
    const open: OpenTransaction = { sql: tx, caller, last: Promise.resolve(), state: 'open' };
    try {
      const result = await current.run(open, () => work(tx));
      // Those inside that it didn't wait for: still part of it.
      for (let last; last !== open.last; ) await (last = open.last);
      open.state = 'done';
      return result;
    } catch (error) {
      open.state = 'failed';
      // The one in progress ends before the connection is given back; those after it are refused.
      await open.last;
      throw error;
    }
  };

  /** `caller`: whose transaction it is; `first`: its settings, unless it is part of another one, which has them. */
  const transaction = <T>(caller: string, work: Work<T>, { first, signal, name }: Start): Promise<T> => {
    const open = current.getStore();
    if (!open || open.state === 'done') {
      return sql
        .begin(async (tx) => {
          const began = performance.now();
          await first?.(tx);
          const result = await run(signal ? stoppedBy(signal, tx) : tx, caller, work);
          const seconds = (performance.now() - began) / 1000;
          if (name && seconds > SLOW_SECONDS) {
            warnSeldom(
              `slow ${name}`,
              `${name} held a connection to the database for ${seconds.toFixed(1)} s, and others may wait for one: make it faster, or a background job (${DOCS}/features/jobs.md)`,
            );
          }
          return result;
        })
        .signal(signal)
        .catch((error: unknown) => {
          // Stopped because nobody waits for the answer: not an error to look into.
          if (signal?.aborted && (error as { code?: unknown }).code === '57014') {
            throw new ApiError(499, 'http_error', 'The caller left before the answer');
          }
          throw error;
        }) as Promise<T>;
    }
    if (open.caller !== caller) {
      const name = caller === SYSTEM ? 'asSystem' : 'a transaction as a user';
      return Promise.reject(
        new Error(
          `Unobase: ${name} inside a transaction of another caller would wait for a second connection, and the backend stops ` +
            'once every connection waits: run it before or after it',
        ),
      );
    }
    // Each in its savepoint, one after the other: two at once would undo each other's changes.
    const result = open.last.then(() => {
      // On its own, it would keep a part of what was to be undone.
      if (open.state === 'failed') throw new Error("Unobase: this transaction didn't run: the transaction it was in has failed");
      return open.sql.begin((tx) => run(tx, caller, work));
    }) as Promise<T>;
    open.last = result.catch(() => {});
    return result;
  };

  return {
    sql,
    asUser: (userId, work, options = {}) => {
      const { twoFactor = false, roles = null, timeoutSeconds, signal, name } = options;
      const settings: Record<string, string> = { role: 'ub_caller', ...limit(timeoutSeconds) };
      if (userId !== null) {
        settings['app.user_id'] = userId;
        if (twoFactor) settings['app.two_factor'] = 'true';
        if (roles) settings['app.roles'] = JSON.stringify(roles);
      }
      return transaction(JSON.stringify([userId, twoFactor, roles]), work, { first: (tx) => set(tx, settings), signal, name });
    },
    asSystem: (work, { timeoutSeconds, signal, name } = {}) =>
      transaction(SYSTEM, work, { ...(timeoutSeconds && { first: (tx) => set(tx, limit(timeoutSeconds)) }), signal, name }),
    close: () => sql.end({ timeout: 5 }),
  };
}

const SYSTEM = 'system';

/** How a transaction starts, when it isn't part of another one. */
interface Start {
  /** Its settings. */
  first?: (tx: TransactionSql) => Promise<unknown>;
  signal?: AbortSignal | undefined;
  name?: string | undefined;
}

const limit = (seconds: number | undefined): Record<string, string> => (seconds ? { statement_timeout: `${Number(seconds)}s` } : {});

/** Settings of this transaction only (`SET LOCAL`), in one query: each is a trip to the database. */
function set(tx: TransactionSql, settings: Record<string, string>): Promise<unknown> {
  const calls = Object.keys(settings).map((_, i) => `set_config($${2 * i + 1}, $${2 * i + 2}, true)`);
  return tx.unsafe(`SELECT ${calls.join(', ')}`, Object.entries(settings).flat(), { prepare: true });
}

/** The same `sql`, each query of which is stopped once the signal aborts, those of its savepoints too. */
function stoppedBy(signal: AbortSignal, sql: TransactionSql): TransactionSql {
  // A query (postgres.js' own class, not exported) has `signal()`; an identifier or a list of values doesn't.
  const stop = (value: unknown): unknown => {
    const query = value as { signal?: (signal: AbortSignal) => unknown } | null | undefined;
    if (typeof query?.signal === 'function') query.signal(signal);
    return value;
  };
  return new Proxy(sql, {
    apply: (target, _this, args) => stop(Reflect.apply(target, undefined, args)),
    get(target, name) {
      const value: unknown = Reflect.get(target, name);
      if (name === 'begin' || name === 'savepoint') {
        return (...args: unknown[]) =>
          Reflect.apply(
            value as () => unknown,
            target,
            args.map((arg) => (typeof arg === 'function' ? (inner: TransactionSql) => arg(stoppedBy(signal, inner)) : arg)),
          );
      }
      if (name === 'unsafe' || name === 'file') return (...args: unknown[]) => stop(Reflect.apply(value as () => unknown, target, args));
      return value;
    },
  });
}
