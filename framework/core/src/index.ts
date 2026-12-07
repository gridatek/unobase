/**
 * @unobase/core: what every Unobase backend needs (docs/architecture.md, "The backend"): settings, the database (run
 * as the user), errors, the user of a request, CORS, the startup check of migrations, and `start()` with the pieces
 * (auth, rpc, storage…, each in its own package). The framework's SQL comes with it (sql/).
 */
export { type Backend, type Piece, type RunningBackend, SessionEvents, start, type StartOptions } from './backend.ts';
export {
  AUTH_MODES,
  type AuthMode,
  ConfigError,
  type Env,
  type Environment,
  ENVIRONMENT_NAME,
  ENVIRONMENTS,
  type ExternalAuthSettings,
  type LoginProviders,
  loadConfig,
  type OAuthClient,
  type Passkeys,
  SMTP_SECURITY,
  type SmtpSecurity,
  type TwoFactor,
  type UnobaseConfig,
} from './config.ts';
export { type CurrentUser, requireRole, requireUser, sqlOptions, type UnobaseEnv } from './context.ts';
export { CORS_HEADERS, CORS_MAX_AGE, CORS_METHODS, cors, isOrigin, openCors } from './cors.ts';
export { type AsUserOptions, createDb, type Db, dbFor, type Sql, type TransactionSql } from './db.ts';
export { ApiError, createErrorHandler, errorBody } from './errors.ts';
export {
  type AppliedMigration,
  compareWithHistory,
  DatabaseNotUpToDateError,
  DEFAULT_SCHEMA,
  FRAMEWORK_HISTORY_TABLE,
  FRAMEWORK_SQL,
  verifyDatabase,
} from './migrations/check.ts';
export { flywayChecksum } from './migrations/checksum.ts';
export { compareVersions, findScripts, locations, type Script, versionKey } from './migrations/scripts.ts';
export { checkPublicSchema, findPublicTables } from './public-schema-guard.ts';
export { type FoundSession, type Sessions } from './sessions.ts';
export { hashToken, hasBearer, newToken, readToken, sessionKey } from './tokens.ts';
