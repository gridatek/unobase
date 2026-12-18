import postgres from 'postgres';

import type { UnobaseConfig } from './config.ts';

/** The values a query takes and gives besides postgres.js' own (`TYPES`, docs/database/types.md). */
export type Types = {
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
 * - {@link Db.asUser}: inside a transaction with `SET LOCAL ROLE authenticated|anon` and `app.user_id` set,
 *   so row-level security applies; `app.two_factor` when the session passed a second step (docs/auth/two-factor.md).
 * - {@link Db.asSystem}: as the application's own database account, without a user. Explicit opt-in.
 *
 * Settings are transaction-local: they are wiped at commit or rollback, before the connection returns to the pool.
 */
/** What SQL knows of the request's session, besides its user. */
export interface AsUserOptions {
  /** The session passed a second step, for `ub_auth.two_factor()` (docs/auth/two-factor.md). */
  twoFactor?: boolean;
  /**
   * External mode (docs/auth/external-auth.md): the token's roles, for `ub_auth.has_role()` and `ub_auth.roles()`
   * (`app.roles`, a JSON array). Null or absent: the roles of `ub_auth.user_roles`.
   */
  roles?: readonly string[] | null;
}

export interface Db {
  /** The connection pool (application account). */
  readonly sql: Sql;
  /**
   * Runs `work` as the given user (`anon` if `userId` is null), with what SQL knows of the request's session
   * ({@link AsUserOptions}; `sqlOptions(c)` gives them for a request).
   */
  asUser<T>(
    userId: string | null,
    work: (sql: TransactionSql) => Promise<T>,
    options?: AsUserOptions,
  ): Promise<T>;
  /** Runs `work` as the application's database account, with no user. Use deliberately. */
  asSystem<T>(work: (sql: TransactionSql) => Promise<T>): Promise<T>;
  /** Closes the pool, waiting for running queries. */
  close(): Promise<void>;
}

/** A bigint as a number, or an error past 2^53: never a wrong number. */
function safeNumber(text: string): number {
  const n = Number(text);
  if (!Number.isSafeInteger(n)) {
    throw new RangeError(
      `${text} is past 2^53: a number can't hold it exactly. Cast it to text in SQL`,
    );
  }
  return n;
}

/**
 * A date or time's text from PostgreSQL, as Temporal reads it: a year before 1 (`0044-03-15 BC`: year -43, as ISO 8601
 * counts) or past 9999 (`10000-01-01`) in ISO's extended form (`-000043`, `+010000`). Infinity has no Temporal value.
 */
function isoYears(text: string): string {
  if (text === 'infinity' || text === '-infinity') {
    throw new RangeError(
      `${text}: no Temporal value is infinite. Use NULL, or cast it to text in SQL`,
    );
  }
  const match = /^(\d{4,})(.*?)( BC)?$/.exec(text);
  if (!match) return text;
  const year = match[3] ? 1 - Number(match[1]) : Number(match[1]);
  const written =
    year >= 0 && year <= 9999
      ? String(year).padStart(4, '0')
      : `${year < 0 ? '-' : '+'}${String(Math.abs(year)).padStart(6, '0')}`;
  return written + match[2];
}

/** A date or time's ISO text, as PostgreSQL reads it: an extended year (`-000043`, `+010000`) its way (`0044 … BC`). */
function pgYears(text: string): string {
  const match = /^([+-]\d{6}|\d{4})(.*)$/.exec(text);
  if (!match) return text;
  const year = Number(match[1]);
  return year >= 1
    ? String(year).padStart(4, '0') + match[2]
    : `${String(1 - year).padStart(4, '0')}${match[2]} BC`;
}

/** A Temporal date or time, or a Date, as a parameter: its ISO text, which PostgreSQL reads. */
const isoText = (value: unknown): string =>
  pgYears(value instanceof Date ? value.toISOString() : String(value));

/** Parses with Temporal; a value past its range (years beyond ±271821) says so, any other its reason. */
function temporal<T>(from: (text: string) => T): (text: string) => T {
  return (text) => {
    const iso = isoYears(text);
    try {
      return from(iso);
    } catch (error) {
      const year = /^[+-]?(\d+)-/.exec(iso);
      if (year && Number(year[1]) > 271_820) {
        throw new RangeError(
          `${text}: past Temporal's range. Cast it to text in SQL`,
        );
      }
      throw new RangeError(
        `${text}: Temporal can't read it (${(error as Error).message})`,
      );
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
  if (negative === parts.length)
    return Temporal.Duration.from('-' + text.replaceAll('-', ''));
  throw new RangeError(
    `interval ${text}: its parts have different signs, which no Temporal.Duration holds. Cast it to text in SQL`,
  );
}

/** A Temporal.Duration as a parameter: PostgreSQL reads a negative one with each part signed (`PT-2H`, not `-PT2H`). */
function intervalText(value: unknown): string {
  if (!(value instanceof Temporal.Duration) || value.sign >= 0)
    return String(value);
  return value
    .negated()
    .toString()
    .replace(/(\d+(?:\.\d+)?)([YMWDHS])/g, '-$1$2');
}

/**
 * The project's values in JavaScript (docs/database/types.md), the same as in the frontend: dates and times are Temporal
 * values (interval: with IntervalStyle iso_8601), bigint a number (an error past 2^53), numeric a string (postgres.js'
 * own: exact). Temporal values are parameters as they are (their ISO text); a Date still is one.
 */
export const TYPES = {
  instant: {
    to: 1184,
    from: [1184],
    serialize: isoText,
    parse: temporal((text) => Temporal.Instant.from(text)),
  },
  dateTime: {
    to: 1114,
    from: [1114],
    serialize: isoText,
    parse: temporal((text) => Temporal.PlainDateTime.from(text)),
  },
  date: {
    to: 1082,
    from: [1082],
    serialize: isoText,
    parse: temporal((text) => Temporal.PlainDate.from(text)),
  },
  time: {
    to: 1083,
    from: [1083],
    serialize: isoText,
    parse: temporal((text) => Temporal.PlainTime.from(text)),
  },
  duration: {
    to: 1186,
    from: [1186],
    serialize: intervalText,
    parse: duration,
  },
  bigint: {
    to: 20,
    from: [20],
    serialize: (value: unknown) => String(value),
    parse: safeNumber,
  },
};

/**
 * postgres.js' options for these values: every pool of the project's database (and the tests') takes them. The
 * connection asks for ISO text, whatever the database's or role's DateStyle and IntervalStyle.
 */
export const TYPE_OPTIONS = {
  types: TYPES,
  connection: { DateStyle: 'ISO, MDY', IntervalStyle: 'iso_8601' },
};

/** postgres.js' options for the project's database: the connection, the pool's size, and how many connections. */
function connection(config: UnobaseConfig['db']) {
  return {
    host: config.host,
    port: config.port,
    database: config.name,
    username: config.user,
    password: config.password,
    max: config.poolMax,
    // db.ssl: verify-full checks the server's certificate against the system's authorities; require only encrypts.
    ...(config.ssl === 'disable'
      ? {}
      : {
          ssl:
            config.ssl === 'verify-full'
              ? ('verify-full' as const)
              : ('require' as const),
        }),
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
 * piece). Its own connections, up to db.pool-size, opened when used.
 */
export function createDriverPool(config: UnobaseConfig['db']): DriverSql {
  return postgres({
    ...connection(config),
    connection: { application_name: 'unobase-auth' },
  });
}

/** Wraps an existing pool (for example one created by tests). */
export function dbFor(sql: Sql): Db {
  const transaction = <T>(
    work: (tx: TransactionSql) => Promise<T>,
  ): Promise<T> => sql.begin(work) as Promise<T>;

  return {
    sql,
    asUser: (userId, work, options) =>
      transaction(async (tx) => {
        if (userId === null) {
          await tx`SET LOCAL ROLE anon`;
        } else {
          await tx`SET LOCAL ROLE authenticated`;
          await tx`SELECT set_config('app.user_id', ${userId}, true)`;
          if (options?.twoFactor) {
            await tx`SELECT set_config('app.two_factor', 'true', true)`;
          }
          if (options?.roles) {
            await tx`SELECT set_config('app.roles', ${JSON.stringify(options.roles)}, true)`;
          }
        }
        return work(tx);
      }),
    asSystem: (work) => transaction(work),
    close: () => sql.end({ timeout: 5 }),
  };
}

/**
 * Rows as the JSON API answers them: each row's own column names in camelCase (`created_at` → `createdAt`, postgres.js's
 * rule), the values as they are. A jsonb value is data: its keys stay as written. For the framework's queries, which
 * keep plain snake_case SQL (no `AS "createdAt"`).
 */
export function camelKeys<T = Record<string, unknown>>(
  rows: readonly object[],
): T[] {
  return rows.map(
    (row) =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
          postgres.toCamel(key),
          value,
        ]),
      ) as T,
  );
}
