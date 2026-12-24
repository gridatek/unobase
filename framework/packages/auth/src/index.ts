/** @unobase/auth: accounts and sessions, external mode, the login server (docs/auth/authentication.md). */
export { auth, type AuthOptions } from './feature.ts';
export { appleClientSecret } from './apple.ts';
export { type BetterAuth, createBetterAuth, providerList } from './better-auth.ts';
export { ExternalAuth, rolesOf } from './external.ts';
export { authRoutes } from './routes.ts';
export { AuthService } from './service.ts';
