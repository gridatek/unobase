import postgres from 'postgres';

import type { MonobaseConfig } from './config.ts';

export type Sql = postgres.Sql;
export type TransactionSql = postgres.TransactionSql;

/**
 * Runs database work with the right identity (the Node version of MonobaseDb.java).
 *
 * - {@link Db.asUser}: inside a transaction with `SET LOCAL ROLE authenticated|anon` and `app.user_id` set,
 *   so row-level security applies.
 * - {@link Db.asSystem}: as the application's own database account, without a user. Explicit opt-in.
 *
 * Settings are transaction-local: they are wiped at commit or rollback, before the connection returns to the pool.
 */
export interface Db {
  /** The connection pool (application account). */
  readonly sql: Sql;
  /** Runs `work` as the given user (`anon` if `userId` is null). */
  asUser<T>(userId: string | null, work: (sql: TransactionSql) => Promise<T>): Promise<T>;
  /** Runs `work` as the application's database account, with no user. Use deliberately. */
  asSystem<T>(work: (sql: TransactionSql) => Promise<T>): Promise<T>;
  /** Closes the pool, waiting for running queries. */
  close(): Promise<void>;
}

export function createDb(config: MonobaseConfig['db']): Db {
  const sql = postgres({
    host: config.host,
    port: config.port,
    database: config.name,
    username: config.user,
    password: config.password,
    max: config.poolMax,
    connection: { application_name: 'monobase' },
  });
  return dbFor(sql);
}

/** Wraps an existing pool (for example one created by tests). */
export function dbFor(sql: Sql): Db {
  const transaction = <T>(work: (tx: TransactionSql) => Promise<T>): Promise<T> =>
    sql.begin(work) as Promise<T>;

  return {
    sql,
    asUser: (userId, work) =>
      transaction(async (tx) => {
        if (userId === null) {
          await tx`SET LOCAL ROLE anon`;
        } else {
          await tx`SET LOCAL ROLE authenticated`;
          await tx`SELECT set_config('app.user_id', ${userId}, true)`;
        }
        return work(tx);
      }),
    asSystem: (work) => transaction(work),
    close: () => sql.end({ timeout: 5 }),
  };
}
