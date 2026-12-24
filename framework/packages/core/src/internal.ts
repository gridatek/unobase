/**
 * @unobase/core/internal: what the framework's own packages use (the features, the adapters, the CLI, the tests): the
 * settings, the database, the request's user, CORS, the startup check of migrations, and the small HTTP layer the
 * features' routes are written on, so that an adapter runs them in any framework. Released with them, one version: no
 * promise between versions. A builder's backend uses @unobase/core (index.ts), never this.
 */
export {
  type FeatureContext,
  type UnobaseOptions,
  createRuntime,
  createUnobase,
  type Handled,
  type Feature,
  NO_SESSIONS,
  type RequestInfo,
  SessionEvents,
  type Unobase,
} from './backend.ts';
export {
  AUTH_MODES,
  type AuthMode,
  ConfigError,
  DB_SSL,
  type DbSsl,
  type Env,
  type Environment,
  ENVIRONMENT_NAME,
  ENVIRONMENTS,
  type ExternalAuthSettings,
  type LoginProviders,
  devModeWarning,
  loadConfig,
  type OAuthClient,
  type Passkeys,
  SMTP_SECURITY,
  type SmtpSecurity,
  type TwoFactor,
  type UnobaseConfig,
} from './config.ts';
export { EMAIL_PLACEHOLDER, type EmailTemplates } from './email-templates.ts';
export { OAUTH_PROVIDERS, type OAuthProvider, type OAuthProviderId, oauthProviders } from './login-providers.ts';
export { requestContext, mountRuntime, nodeMiddleware } from './request.ts';
export { type RequestDb, type UnobaseRequestContext } from './request.ts';
export { type CurrentUser, requireRole, requireUser, sqlOptions } from './context.ts';
export { CORS_HEADERS, CORS_MAX_AGE, CORS_METHODS, cors, isOrigin, openCors } from './cors.ts';
export {
  type AsUserOptions,
  createDb,
  createDriverPool,
  type Db,
  dbFor,
  type DriverSql,
  type Sql,
  type TransactionSql,
  TYPE_OPTIONS,
} from './db.ts';
export { ApiError, createErrorHandler, errorBody, type ErrorBody, errorJson, NOT_FOUND_BODY } from './errors.ts';
export { FRAMEWORK_PATHS } from './public-routes.ts';
export { bodyLimit } from './http/body-limit.ts';
export { BodyTooLargeError, Context, RequestReader, type RequestState } from './http/context.ts';
export {
  type CookieOptions,
  deleteCookie,
  deleteSessionCookie,
  getCookie,
  parseCookies,
  serializeCookie,
  setCookie,
  setSessionCookie,
} from './http/cookie.ts';
export { sendResponse, toRequest } from './http/node.ts';
export { type Handler, type Next, type RouteInfo, Router } from './http/router.ts';
export { checkOptions } from './options.ts';
export { formatSSE, type SSEMessage, type SSEStream, streamSSE } from './http/sse.ts';
export {
  type AppliedMigration,
  compareWithHistory,
  DatabaseNotUpToDateError,
  DEFAULT_SCHEMA,
  FRAMEWORK_HISTORY_TABLE,
  FRAMEWORK_SQL,
  functionsWithoutFile,
  stillPublicFunctions,
  uncalledFunctions,
  verifyDatabase,
} from './migrations/check.ts';
export { flywayChecksum } from './migrations/checksum.ts';
export { compareVersions, findScripts, locations, type Script, versionKey } from './migrations/scripts.ts';
export { checkFnSchema } from './fn-schema-guard.ts';
export { type FoundSession, type Sessions } from './sessions.ts';
export { hashToken, hasBearer, newToken, plainToken, readToken, sessionKey } from './tokens.ts';
