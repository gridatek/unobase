import { betterAuth } from 'better-auth';
import { bearer } from 'better-auth/plugins';
import { PostgresJSDialect } from 'kysely-postgres-js';

import type { UnobaseConfig } from '../config.ts';
import type { Sql } from '../db.ts';

/** The link of a reset email, given by Better Auth to the callback, sent by AuthService. */
export type SendResetPassword = (user: { id: string; email: string }, token: string) => Promise<void>;

/** How long a password reset link works, in seconds (docs/authentication.md). */
export const RESET_PASSWORD_SECONDS = 60 * 60;

/**
 * Better Auth (docs/better-auth.md), configured on Unobase's tables: `ub_auth.users`, `sessions`, `accounts`,
 * `verifications` and `rate_limits` (framework/sql/migrations V1 and V7), with uuid ids, through the app's own
 * postgres.js pool. Its HTTP handler is not mounted: today's `/auth/*` endpoints call it on the server (auth.api).
 */
export function createBetterAuth(sql: Sql, config: UnobaseConfig, sendResetPassword: SendResetPassword) {
  const auth = config.auth;
  return betterAuth({
    baseURL: `http://localhost:${config.port}`,
    basePath: '/auth',
    secret: auth.secret,
    trustedOrigins: [config.appUrl, ...config.cors.origins],
    telemetry: { enabled: false },
    logger: { level: 'error' },
    database: { dialect: new PostgresJSDialect({ postgres: sql }), type: 'postgres', schemaName: 'ub_auth' },
    advanced: {
      database: { generateId: 'uuid' },
      cookies: {
        session_token: {
          name: auth.cookieName,
          attributes: { httpOnly: true, secure: auth.cookieSecure, sameSite: 'lax', path: '/' },
        },
      },
    },
    session: {
      modelName: 'sessions',
      expiresIn: auth.sessionDays * 24 * 60 * 60,
      fields: {
        expiresAt: 'expires_at',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
        ipAddress: 'ip_address',
        userAgent: 'user_agent',
        userId: 'user_id',
      },
    },
    user: {
      modelName: 'users',
      fields: { emailVerified: 'email_verified', createdAt: 'created_at', updatedAt: 'updated_at' },
    },
    account: {
      modelName: 'accounts',
      fields: {
        accountId: 'account_id',
        providerId: 'provider_id',
        userId: 'user_id',
        accessToken: 'access_token',
        refreshToken: 'refresh_token',
        idToken: 'id_token',
        accessTokenExpiresAt: 'access_token_expires_at',
        refreshTokenExpiresAt: 'refresh_token_expires_at',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
    },
    verification: {
      modelName: 'verifications',
      fields: { expiresAt: 'expires_at', createdAt: 'created_at', updatedAt: 'updated_at' },
    },
    rateLimit: { storage: 'database', modelName: 'rate_limits', fields: { lastRequest: 'last_request' } },
    emailAndPassword: {
      enabled: true,
      // Checked by AuthService first, with today's error codes.
      minPasswordLength: 8,
      maxPasswordLength: 128,
      requireEmailVerification: auth.requireVerifiedEmail,
      autoSignIn: !auth.requireVerifiedEmail,
      resetPasswordTokenExpiresIn: RESET_PASSWORD_SECONDS,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: ({ user, token }) => sendResetPassword(user, token),
    },
    plugins: [bearer()],
  });
}

export type BetterAuth = ReturnType<typeof createBetterAuth>;
