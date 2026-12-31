import { AsyncLocalStorage } from 'node:async_hooks';

import postgres from 'postgres';

import type { UnobaseConfig } from './config.ts';
import { databaseFunctions, type DatabaseFunctions } from './database-functions.ts';
import { expectedDateTime } from './date-times.ts';
import { DOCS } from './docs.ts';
import { ApiError } from './errors.ts';
import { CONNECTION_WAIT_SECONDS, warnSeldom } from './log.ts';
import { keyedCall, once } from './once.ts';
import { whatRuns } from './running.ts';

export type Sql = postgres.Sql;
export type TransactionSql = postgres.TransactionSql;

/**
 * Runs database work with the right identity.
 *
 * - {@link Db.transaction}: as whoever is calling.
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
  /** The id of the admin who is acting as this user, for `ub.impersonated_by()` and the audit log. */
  impersonatedBy?: string | null;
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
   * Runs `work` as the request's caller: `ub.user_id()` is the logged-in user, null for a visitor. In a job, as who it runs
   * as. Inside another one, it is part of it. Elsewhere (a script, the startup) nobody is calling: `asSystem`.
   *
   * In a request, each query runs `backend.function-timeout-seconds` at most (a 504), and a request that only reads (GET,
   * QUERY) is stopped when its caller leaves.
   */
  transaction<T>(work: (sql: TransactionSql) => Promise<T>): Promise<T>;
  /**
   * {@link transaction}, once for the request's `Idempotency-Key`: sent again with it, the request gets the result of the
   * first one, and `work` doesn't run. The result is kept as JSON, and always given so. `args`: what the request asks;
   * the same key with others is refused (422 `key_reused`). Without a key, and in a job: a transaction like another.
   */
  once<T>(args: object, work: (sql: TransactionSql) => Promise<T>): Promise<T>;
  /**
   * Runs `work` as the given user (an anonymous visitor if `userId` is null), with what SQL knows of a session
   * ({@link AsUserOptions}). For the request's caller: {@link transaction}, which knows them.
   */
  asUser<T>(userId: string | null, work: (sql: TransactionSql) => Promise<T>, options?: AsUserOptions): Promise<T>;
  /**
   * The project's SQL functions, those of `fn`, with their arguments by name: `ub.db.fn.create_project({ project_name })`.
   * As the caller, or part of the open transaction, whoever's it is. The rpc feature's. (docs/get-started/backend.md)
   */
  readonly fn: DatabaseFunctions;
  /** Runs `work` as the application's database account, with no user. Use deliberately. */
  asSystem<T>(work: (sql: TransactionSql) => Promise<T>, options?: Pick<AsUserOptions, 'signal' | 'timeoutSeconds' | 'name'>): Promise<T>;
  /** Closes the pool, waiting for running queries. */
  close(): Promise<void>;
}

/** The database of a pool, and what the functions of `ub` run in. */
export interface PoolDb extends Db {
  /** Given by the rpc feature, which knows them. */
  fn: DatabaseFunctions;
  /**
   * Part of the open transaction, whoever's it is; else {@link Db.transaction}. `asks`: who, for its error. Null: it
   * doesn't matter who is calling, nor whether anyone is; one query, straight on the pool.
   */
  joined<T>(asks: string | null, work: Work<T>): Promise<T>;
}

/** A bigint as a number, or an error past 2^53: never a wrong number. */
function safeNumber(text: string): number {
  const n = Number(text);
  if (!Number.isSafeInteger(n)) {
    throw new RangeError(`${text} is past 2^53: a number can't hold it exactly. Cast it to text in SQL`);
  }
  return n;
}

/** A date and time's text from PostgreSQL (`2026-12-18 14:32:40+00`), as its own JSON writes it (`2026-12-18T14:32:40+00:00`). */
const isoText = (text: string): string =>
  text.replace(/ (\d\d:[\d:.]+)(?:([+-]\d\d)(?![\d:]))?/, (_, time: string, zone?: string) => `T${time}${zone ? `${zone}:00` : ''}`);

const dateText = (value: unknown): string => (value instanceof Date ? value.toISOString() : String(value));

/** The text of a date and time for its type, or an error: PostgreSQL would guess. */
const dateTimeText = (type: 'timestamptz' | 'timestamp') => (value: unknown): string => {
  const text = dateText(value);
  const expected = expectedDateTime(type, text);
  if (expected) throw new TypeError(`"${text}" is not ${expected}`);
  return text;
};

/**
 * The project's values in JavaScript (docs/database/types.md), those of the API's JSON and of `unobase types`: dates and
 * times are their ISO text, bigint a number (an error past 2^53), numeric a number.
 */
const TYPES = {
  /** A moment, as postgres.js' own `date`: `sql.typed.date(…)` sends a `timestamptz`. */
  date: { to: 1184, from: [1184], serialize: dateTimeText('timestamptz'), parse: isoText },
  localDate: { to: 1114, from: [1114], serialize: dateTimeText('timestamp'), parse: isoText },
  day: { to: 1082, from: [1082], serialize: dateText, parse: isoText },
  bigint: { to: 20, from: [20], serialize: (value: unknown) => String(value), parse: safeNumber },
  numeric: { to: 1700, from: [1700], serialize: (value: unknown) => String(value), parse: Number },
};

/** Every connection's, whatever the server's, the database's or the role's time zone (docs/database/dates.md). */
const UTC = { TimeZone: 'UTC' };

/**
 * postgres.js' options for these values: every pool of the project's database (and the tests') takes them. The
 * connection asks for ISO text, whatever the database's or role's DateStyle and IntervalStyle.
 */
export const TYPE_OPTIONS = { types: TYPES, connection: { ...UTC, DateStyle: 'ISO, MDY', IntervalStyle: 'iso_8601' } };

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

export function createDb(config: UnobaseConfig['db'], storageUrl?: string, backendUrl?: string): PoolDb {
  const sql = postgres({
    ...connection(config),
    types: TYPE_OPTIONS.types,
    connection: { ...TYPE_OPTIONS.connection, application_name: 'unobase' },
  });
  return dbFor(sql, storageUrl, backendUrl);
}

/**
 * A pool with postgres.js' own types (Date, bigint as text), for a library that expects them: Better Auth (the auth
 * feature). Its own connections, up to db.pool-size, opened when used.
 */
export function createDriverPool(config: UnobaseConfig['db']): Sql {
  return postgres({ ...connection(config), connection: { ...UTC, application_name: 'unobase-auth' } });
}

/** One connection of its own, for what can't wait when every other is held by a call: the health check, the jobs' leases, the list
 * of the functions in dev mode. */
export function createOwnConnection(config: UnobaseConfig['db'], name: 'unobase-health' | 'unobase-jobs' | 'unobase-functions'): Sql {
  return postgres({ ...connection(config), max: 1, connection: { ...UTC, application_name: name } });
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
export function dbFor(sql: Sql, storageUrl?: string, backendUrl?: string): PoolDb {
  // A transaction can share a connection with another deployment. Never persist its public base URL.
  const storage: Record<string, string> = {
    ...(storageUrl && { 'app.storage_url': storageUrl }),
    ...(backendUrl && { 'app.backend_url': backendUrl }),
  };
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

  const asCaller = async <T>(asks: string, work: Work<T>): Promise<T> => whatRuns(asks, sql).transaction(work);

  return {
    sql,
    transaction: (work) => asCaller('ub.db.transaction()', work),
    once: async (args, work) => {
      const asks = 'ub.db.once()';
      const { state } = whatRuns(asks, sql);
      const call = state && keyedCall(state, JSON.stringify(args));
      const answer = await asCaller(asks, (tx) => {
        const run = async () => JSON.stringify(await work(tx)) ?? null; // undefined: nothing, which JSON doesn't write
        return call ? once(tx, call, run) : run();
      });
      return answer === null ? undefined : JSON.parse(answer);
    },
    fn: databaseFunctions((name) => Promise.reject(new Error(`Unobase: ub.db.fn.${name}() needs the rpc feature: add rpc() to the features`))),
    joined: (asks, work) => {
      const open = current.getStore();
      if (open && open.state !== 'done') return transaction(open.caller, work, {});
      return asks === null ? work(sql as unknown as TransactionSql) : asCaller(asks, work);
    },
    asUser: (userId, work, options = {}) => {
      const { twoFactor = false, roles = null, impersonatedBy = null, timeoutSeconds, signal, name } = options;
      const settings: Record<string, string> = { role: 'ub_caller', ...storage, ...limit(timeoutSeconds) };
      if (userId !== null) {
        settings['app.user_id'] = userId;
        if (twoFactor) settings['app.two_factor'] = 'true';
        if (roles) settings['app.roles'] = JSON.stringify(roles);
        if (impersonatedBy) settings['app.impersonated_by'] = impersonatedBy;
      }
      return transaction(JSON.stringify([userId, twoFactor, roles, impersonatedBy]), work, { first: (tx) => set(tx, settings), signal, name });
    },
    asSystem: (work, { timeoutSeconds, signal, name } = {}) =>
      transaction(SYSTEM, work, {
        ...(timeoutSeconds || storageUrl ? { first: (tx) => set(tx, { ...storage, ...limit(timeoutSeconds) }) } : {}),
        signal, name,
      }),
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
