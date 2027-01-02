/**
 * @unobase/core: a Unobase backend (docs/get-started/backend.md): `createUnobase()` with the features it uses (auth, rpc,
 * storage…, each in its own package), served by its framework's adapter (`@unobase/hono`, `@unobase/express`,
 * `@unobase/fastify`, `@unobase/nestjs`). The framework's SQL comes with it (sql/).
 *
 * The names a version promises: the builder's. The features' plumbing is @unobase/core/internal, no promise.
 */
export {
  type FeatureContext,
  type UnobaseOptions,
  createUnobase,
  type Feature,
  type Unobase,
} from './backend.ts';
export { ConfigError, type Environment, type UnobaseConfig } from './config.ts';
export { type CurrentUser, type CurrentUserFunctions } from './context.ts';
export { type DatabaseFunctions, type ProjectTypes } from './database-functions.ts';
export { type AsUserOptions, type Db, type Sql, type TransactionSql } from './db.ts';
export { type RowChange } from './sql-functions.ts';
export { ApiError, type ErrorBody } from './errors.ts';
export { type RateLimitPeriod } from './rate-limit.ts';
export { type JobOptions, type SqlFunctions, type TemplateValues } from './sql-functions.ts';
export { type Texts } from './translations.ts';
