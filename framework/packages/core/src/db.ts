import postgres from 'postgres';

import type { UnobaseConfig } from './config.ts';

export type Sql = postgres.Sql;
export type TransactionSql = postgres.TransactionSql;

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
  asUser<T>(userId: string | null, work: (sql: TransactionSql) => Promise<T>, options?: AsUserOptions): Promise<T>;
  /** Runs `work` as the application's database account, with no user. Use deliberately. */
  asSystem<T>(work: (sql: TransactionSql) => Promise<T>): Promise<T>;
  /** Closes the pool, waiting for running queries. */
  close(): Promise<void>;
}

export function createDb(config: UnobaseConfig['db']): Db {
  const sql = postgres({
    host: config.host,
    port: config.port,
    database: config.name,
    username: config.user,
    password: config.password,
    max: config.poolMax,
    // db.ssl: verify-full checks the server's certificate against the system's authorities; require only encrypts.
    ...(config.ssl === 'disable' ? {} : { ssl: config.ssl === 'verify-full' ? 'verify-full' : 'require' }),
    connection: { application_name: 'unobase' },
  });
  return dbFor(sql);
}

/** Wraps an existing pool (for example one created by tests). */
export function dbFor(sql: Sql): Db {
  const transaction = <T>(work: (tx: TransactionSql) => Promise<T>): Promise<T> => sql.begin(work) as Promise<T>;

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
