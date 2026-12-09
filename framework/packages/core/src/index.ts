/**
 * @unobase/core: what every Unobase backend needs (docs/contributing/architecture.md, "The backend"): settings, the database (run
 * as the user), errors, the user of a request, CORS, the startup check of migrations, `createBackend()` with the
 * pieces (auth, rpc, storage…, each in its own package), and the small HTTP layer the pieces' routes are written on, so
 * that an adapter runs them in any framework (`@unobase/hono`, `@unobase/express`, `@unobase/fastify`). The
 * framework's SQL comes with it (sql/).
 */
export {
  type Backend,
  type BackendOptions,
  createBackend,
  type Handled,
  type Piece,
  type RequestInfo,
  type RunningBackend,
  type ServeOptions,
  SessionEvents,
  type Unobase,
} from './backend.ts';
export {
  AUTH_MODES,
  type AuthMode,
  ConfigError,
  DB_SSL,
  type DbSsl,
  type UnobaseEnv,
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
export { type CurrentUser, requireRole, requireUser, sqlOptions } from './context.ts';
export { CORS_HEADERS, CORS_MAX_AGE, CORS_METHODS, cors, isOrigin, openCors } from './cors.ts';
export { type AsUserOptions, createDb, type Db, dbFor, type Sql, type TransactionSql } from './db.ts';
export { ApiError, createErrorHandler, errorBody, type ErrorBody, errorJson } from './errors.ts';
export { bodyLimit } from './http/body-limit.ts';
export { BodyTooLargeError, RequestReader, type RequestState, UnobaseContext } from './http/context.ts';
export {
  type CookieOptions,
  deleteCookie,
  getCookie,
  parseCookies,
  serializeCookie,
  setCookie,
} from './http/cookie.ts';
export { sendResponse, toRequest } from './http/node.ts';
export { type RouteInfo, type UnobaseHandler, type UnobaseNext, UnobaseRouter } from './http/router.ts';
export { formatSSE, type SSEMessage, type SSEStream, streamSSE } from './http/sse.ts';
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
