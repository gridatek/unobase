/** @unobase/auth: accounts and sessions, external mode, the login server (docs/auth/authentication.md). */
export { auth, type AuthOptions, isAuthOpenPath } from './feature.ts';
export { appleClientSecret } from './apple.ts';
export {
  type AuthCallbacks,
  type BetterAuth,
  createBetterAuth,
  LOGIN_SERVER_PATHS,
  providerList,
  SOCIAL_PATHS,
} from './better-auth.ts';
export { ExternalAuth, rolesOf } from './external.ts';
export { authRoutes } from './routes.ts';
export { AuthService, type LoginResult, type Passkey, type Session, type UserSession } from './service.ts';
