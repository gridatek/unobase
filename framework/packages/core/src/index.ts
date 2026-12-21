/**
 * @unobase/core: a Unobase backend (docs/get-started/backend.md): `createBackend()` with the features it uses (auth, rpc,
 * storage…, each in its own package), served by its framework's adapter (`@unobase/hono`, `@unobase/express`,
 * `@unobase/fastify`). The framework's SQL comes with it (sql/).
 *
 * The names a version promises: the builder's. The features' plumbing is @unobase/core/internal, no promise.
 */
export {
  type Backend,
  type BackendOptions,
  createBackend,
  createUnobase,
  type Feature,
  type RunningBackend,
  type Unobase,
} from './backend.ts';
export { ConfigError, type Environment, type UnobaseConfig } from './config.ts';
export { type RequestDb, type UnobaseRequest } from './request.ts';
export { type CurrentUser } from './context.ts';
export { type AsUserOptions, type Db, type Sql, type TransactionSql } from './db.ts';
export { ApiError, type ErrorBody } from './errors.ts';
