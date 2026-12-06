/**
 * Spike (docs/better-auth.md, "First: a spike"): the Better Auth configuration this design assumes. Not used by the
 * server; run by spike/run.ts against a database given in SPIKE_DATABASE_URL.
 */
import { betterAuth } from 'better-auth';
import { bearer } from 'better-auth/plugins';
import { PostgresJSDialect } from 'kysely-postgres-js';
import postgres from 'postgres';

export interface Sent {
  kind: string;
  to: string;
  url: string;
  token: string;
}

export function createAuth(url: string, sent: Sent[] = []) {
  const sql = postgres(url, { max: 4, onnotice: () => {} });
  const auth = betterAuth({
    baseURL: 'http://localhost:10101',
    basePath: '/auth',
    secret: 'spike-secret-spike-secret-spike-secret-0123456789',
    trustedOrigins: ['http://localhost:10100'],
    database: { dialect: new PostgresJSDialect({ postgres: sql }), type: 'postgres', schemaName: 'ub_auth' },
    advanced: { database: { generateId: 'uuid' } },
    user: {
      modelName: 'users',
      fields: { emailVerified: 'email_verified', createdAt: 'created_at', updatedAt: 'updated_at' },
    },
    session: {
      modelName: 'sessions',
      fields: {
        expiresAt: 'expires_at',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
        ipAddress: 'ip_address',
        userAgent: 'user_agent',
        userId: 'user_id',
      },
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
      accountLinking: { enabled: true, trustedProviders: [] },
    },
    verification: {
      modelName: 'verifications',
      fields: { expiresAt: 'expires_at', createdAt: 'created_at', updatedAt: 'updated_at' },
    },
    rateLimit: {
      enabled: true,
      storage: 'database',
      modelName: 'rate_limits',
      fields: { lastRequest: 'last_request' },
    },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: false,
      sendResetPassword: async ({ user, url, token }) => {
        sent.push({ kind: 'password_reset', to: user.email, url, token });
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendVerificationEmail: async ({ user, url, token }) => {
        sent.push({ kind: 'verification', to: user.email, url, token });
      },
    },
    plugins: [bearer()],
  });
  return { auth, sql };
}
