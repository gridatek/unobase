import { oauthProvider } from '@better-auth/oauth-provider';
import { getAuthenticatorName, passkey } from '@better-auth/passkey';
import type { Db, UnobaseConfig } from '@unobase/core';
import type { DriverSql } from '@unobase/core/internal';
import { type LoginProviders, oauthProviders } from '@unobase/core/internal';
import { type AuthContext, betterAuth, type BetterAuthPlugin } from 'better-auth';
import type { SocialProviders } from 'better-auth/social-providers';
import { admin, bearer, customSession, emailOTP, genericOAuth, jwt, oneTimeToken, twoFactor } from 'better-auth/plugins';
import { PostgresJSDialect } from 'kysely-postgres-js';

import { appleClientSecret } from './apple.ts';
import { type AuthEvents, authRules, RESET_PASSWORD_SECONDS } from './rules.ts';

/** The generic OpenID Connect provider's id (`auth.providers.oidc.*`), used like the built-in ones: `provider: 'oidc'`. */
export const OIDC_PROVIDER = 'oidc';

/** How long a login waits for its second step, in seconds (docs/auth/two-factor.md). */
const TWO_FACTOR_TICKET_SECONDS = 5 * 60;

/**
 * The login server's access tokens live 5 minutes: the longest an app keeps a user after a role change, or after logout
 * when it has no back-channel logout.
 */
export const LOGIN_SERVER_ACCESS_TOKEN_SECONDS = 5 * 60;

/**
 * The browser's address, as the backend found it (`backend.client-address-header`, else the connection's), on each
 * request handed to Better Auth, its limits counted per its value. Set by the backend only: the browser's own is replaced.
 */
export const CLIENT_ADDRESS_HEADER = 'x-unobase-client-address';

/** How long an email login's code works, in seconds, and how many wrong tries kill it (docs/auth/passwordless.md). */
const EMAIL_LOGIN_SECONDS = 15 * 60;
const EMAIL_LOGIN_ATTEMPTS = 5;

export interface BetterAuthParts {
  /** The project's plugins (docs/auth/plugins.md). */
  plugins?: readonly BetterAuthPlugin[];
  /** Serve what an admin does with the users, `/admin/*`: where the admin feature is (docs/features/admin.md). */
  admin?: boolean;
}

/**
 * Better Auth (docs/auth/better-auth.md), configured on Unobase's tables: `ub.users`, `sessions`, `accounts`,
 * `verifications`, `rate_limits`, `passkeys`, `two_factors`, and the login server's `oauth_*` and `jwks`
 * (framework/packages/core/sql/migrations V1 and V7), with uuid ids, through the app's own postgres.js pool. Its endpoints are
 * served as they are, for its own clients; what Unobase adds to them is in rules.ts.
 */
export function createBetterAuth(
  sql: DriverSql,
  config: UnobaseConfig,
  db: Db,
  events: AuthEvents,
  parts: BetterAuthParts = {},
) {
  const auth = config.auth;
  const providers = auth.providers;
  const context = async (): Promise<AuthContext> => (await instance.$context) as unknown as AuthContext;
  const rules = authRules(db, config, events, context);
  const { login, signup } = auth.rateLimit;
  // The roles and bans, on every backend: a banned user logs in nowhere. No role by default.
  const adminPlugin = admin({
    defaultRole: '',
    schema: {
      user: { fields: { banReason: 'ban_reason', banExpires: 'ban_expires' } },
      session: { fields: { impersonatedBy: 'impersonated_by' } },
    },
  });
  const adminPaths = Object.values(adminPlugin.endpoints).map((endpoint) => endpoint.path);
  const instance = betterAuth({
    baseURL: config.backendUrl,
    disabledPaths: parts.admin ? NOT_SERVED : [...NOT_SERVED, ...adminPaths],
    secret: auth.secret,
    trustedOrigins: [
      config.appUrl,
      config.backendUrl,
      ...config.cors.origins,
      // Apple sends the user back with a POST from its own page.
      ...(providers.apple ? ['https://appleid.apple.com'] : []),
    ],
    // Errors of a provider login without an errorCallbackURL: the frontend's login page, ?error=<code>.
    onAPIError: { errorURL: `${config.appUrl}/login` },
    telemetry: { enabled: false },
    logger: { level: 'error' },
    database: { dialect: new PostgresJSDialect({ postgres: sql }), type: 'postgres', schemaName: 'ub' },
    advanced: {
      database: { generateId: 'uuid' },
      // The cookies' names as written: over HTTPS, Better Auth adds `__Secure-` to them, and the backend reads the
      // session's by its name. Secure as the setting says, all of them.
      useSecureCookies: false,
      defaultCookieAttributes: { secure: auth.cookieSecure },
      // Its limits per address count per the address the backend put there, never one the browser sent.
      ipAddress: { ipAddressHeaders: [CLIENT_ADDRESS_HEADER] },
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
      // The session passed a second step (docs/auth/two-factor.md): set by rules.ts, never by a request.
      additionalFields: {
        twoFactor: { type: 'boolean', required: false, defaultValue: false, input: false, fieldName: 'two_factor' },
      },
    },
    user: {
      modelName: 'users',
      fields: { emailVerified: 'email_verified', createdAt: 'created_at', updatedAt: 'updated_at' },
      ...rules.user,
    },
    account: {
      modelName: 'accounts',
      // Linking a provider to an existing user with the same email: only when the provider vouches for the email and
      // the user's own email is verified (docs/auth/social-login.md, "Linking accounts"). The last way to log in can't be
      // removed. The provider's tokens are encrypted with auth.secret.
      accountLinking: { enabled: true, trustedProviders: [], allowDifferentEmails: false, allowUnlinkingAll: false },
      encryptOAuthTokens: true,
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
    rateLimit: {
      // auth.rate-limit.enabled, outside the local environment: not Better Auth's default (NODE_ENV production).
      enabled: auth.rateLimit.enabled,
      storage: 'database',
      modelName: 'rate_limits',
      fields: { lastRequest: 'last_request' },
      // A minute per address (docs/auth/login-server.md, "Limits per address"), instead of Better Auth's own numbers.
      customRules: Object.fromEntries([
        ...LOGIN_PATHS.map((path) => [path, { window: 60, max: login }]),
        ...SIGNUP_PATHS.map((path) => [path, { window: 60, max: signup }]),
      ]),
    },
    socialProviders: socialProviders(providers),
    emailAndPassword: {
      enabled: auth.passwordLogin,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      requireEmailVerification: auth.requireVerifiedEmail,
      autoSignIn: !auth.requireVerifiedEmail,
      resetPasswordTokenExpiresIn: RESET_PASSWORD_SECONDS,
      revokeSessionsOnPasswordReset: true,
      ...rules.emailAndPassword,
    },
    emailVerification: rules.emailVerification,
    databaseHooks: rules.databaseHooks,
    hooks: rules.hooks,
    plugins: [
      bearer(),
      adminPlugin,
      // The roles as a list (docs/auth/authentication.md, "Roles"), in `/api/auth/get-session` and for each request.
      customSession(async ({ user, session }) => ({ user: { ...user, roles: rolesIn((user as { role?: string | null }).role) }, session })),
      // Token mode (docs/auth/social-login.md): the callback's session becomes a one-time code, exchanged by the client.
      oneTimeToken({ expiresIn: 1, storeToken: 'hashed', disableClientRequest: true, disableSetSessionCookie: true }),
      // Email login (docs/auth/passwordless.md): a 6-digit code, stored hashed, replaced by each new email, with a
      // link to the frontend's /email-login page.
      ...(auth.emailLogin
        ? [
            emailOTP({
              otpLength: 6,
              expiresIn: EMAIL_LOGIN_SECONDS,
              allowedAttempts: EMAIL_LOGIN_ATTEMPTS,
              storeOTP: 'hashed',
              resendStrategy: 'rotate',
              disableSignUp: !auth.emailLoginSignup,
              sendVerificationOTP: async ({ email, otp }) => {
                const link = `${config.appUrl}/email-login?${new URLSearchParams({ email, code: otp })}`;
                await db.sql`SELECT ub.send_email_login_email(${email}, ${link}, ${otp})`;
              },
            }),
          ]
        : []),
      // Passkeys (docs/auth/passwordless.md): user verification required, discoverable (no email to type at login), no
      // attestation.
      ...(auth.passkeys
        ? [
            passkey({
              rpID: auth.passkeys.rpId,
              rpName: auth.passkeys.rpName,
              origin: auth.passkeys.origins,
              authenticatorSelection: { userVerification: 'required', residentKey: 'required' },
              // Without a name from the user: the password manager or platform that made it, when its AAGUID says.
              registration: {
                afterVerification: async ({ verification }) => ({
                  name: getAuthenticatorName(verification.registrationInfo?.aaguid) ?? 'Passkey',
                }),
              },
              schema: {
                passkey: {
                  modelName: 'passkeys',
                  fields: {
                    publicKey: 'public_key',
                    userId: 'user_id',
                    credentialID: 'credential_id',
                    deviceType: 'device_type',
                    backedUp: 'backed_up',
                    createdAt: 'created_at',
                  },
                },
              },
            }),
          ]
        : []),
      // Two-factor (docs/auth/two-factor.md): an authenticator app's codes (TOTP) and 10 recovery codes, both encrypted with
      // auth.secret. A login by password or by an emailed code waits for its second step.
      ...(auth.twoFactor
        ? [
            alsoAfterEmailCode(twoFactor({
              issuer: auth.twoFactor.issuer,
              allowPasswordless: true,
              twoFactorCookieMaxAge: TWO_FACTOR_TICKET_SECONDS,
              totpOptions: { digits: 6, period: 30 },
              backupCodeOptions: { amount: 10, length: 10 },
              schema: {
                user: { fields: { twoFactorEnabled: 'two_factor_enabled' } },
                twoFactor: {
                  modelName: 'two_factors',
                  fields: {
                    backupCodes: 'backup_codes',
                    userId: 'user_id',
                    failedVerificationCount: 'failed_verification_count',
                    lockedUntil: 'locked_until',
                  },
                },
              },
            })),
          ]
        : []),
      ...(auth.loginServer ? loginServerPlugins(config, db) : []),
      ...(providers.oidc
        ? [
            genericOAuth({
              config: [
                {
                  providerId: OIDC_PROVIDER,
                  name: providers.oidc.name,
                  discoveryUrl: `${providers.oidc.issuer}/.well-known/openid-configuration`,
                  clientId: providers.oidc.clientId,
                  clientSecret: providers.oidc.clientSecret,
                  scopes: ['openid', 'email', 'profile'],
                  pkce: true,
                },
              ],
            }),
          ]
        : []),
      // The project's, last: they build on the others. Typed as none, for the types of the endpoints we call.
      ...((parts.plugins ?? []) as []),
    ],
  });
  return instance;
}

/**
 * Better Auth's endpoints that aren't served. Its codes by email are for logging in (docs/auth/passwordless.md): a password is
 * reset and an address confirmed with a link. A session is no token of the login server: apps get theirs with a code.
 */
const NOT_SERVED = [
  '/email-otp/check-verification-otp',
  '/email-otp/verify-email',
  '/email-otp/request-password-reset',
  '/forget-password/email-otp',
  '/email-otp/reset-password',
  '/email-otp/request-email-change',
  '/email-otp/change-email',
  '/token',
];

/** The endpoints limited as login attempts, whatever the email: a password or a code can be guessed there. */
const LOGIN_PATHS = [
  '/sign-in/*',
  '/two-factor/*',
  '/passkey/verify-authentication',
  '/change-password',
  '/delete-user',
];
/** Those that make accounts or send emails. */
const SIGNUP_PATHS = [
  '/sign-up/*',
  '/request-password-reset',
  '/send-verification-email',
  '/email-otp/send-verification-otp',
  '/change-email',
];

/** The roles in Better Auth's field: names separated by commas. */
export const rolesIn = (role: string | null | undefined): string[] => (role ? role.split(',') : []);

/** A user's roles in one of the login server's apps (its client id), for its access tokens. */
async function appRoles(db: Db, userId: string, app: string): Promise<string[]> {
  const rows = await db.sql<{ role: string }[]>`
    SELECT role FROM ub.user_roles WHERE user_id = ${userId} AND app = ${app} ORDER BY role`;
  return rows.map((row) => row.role);
}

/** The emailed code is one factor, as a password: with two-factor on, that login waits for the second step too. */
function alsoAfterEmailCode<T extends BetterAuthPlugin>(plugin: T): T {
  const after = plugin.hooks!.after!.map((hook) => ({
    ...hook,
    matcher: (context: Parameters<typeof hook.matcher>[0]) => context.path === '/sign-in/email-otp' || hook.matcher(context),
  }));
  return { ...plugin, hooks: { ...plugin.hooks, after } };
}

/**
 * The login server (docs/auth/login-server.md): Better Auth's oauth-provider, for the apps registered with
 * `ub.register_client`, and jwt, which signs their tokens (RS256, read by any OpenID Connect library; the private
 * key encrypted with auth.secret in `ub.jwks`). The login page is the frontend's `/login`: once logged in, Better Auth's
 * client (its oauthProviderClient plugin) sends the browser back to the app. Apps not
 * trusted (another company's) then go through the frontend's `/consent` page. When a session
 * ends, the apps registered with a back-channel logout URI are told at once.
 */
function loginServerPlugins(config: UnobaseConfig, db: Db) {
  const insecureRedirectUri = localRedirectUris(config);
  return [
    jwt({
      disableSettingJwtHeader: true,
      jwks: { keyPairConfig: { alg: 'RS256', modulusLength: 2048 } },
      schema: {
        jwks: {
          modelName: 'jwks',
          fields: {
            publicKey: 'public_key',
            privateKey: 'private_key',
            createdAt: 'created_at',
            expiresAt: 'expires_at',
          },
        },
      },
    }),
    oauthProvider({
      loginPage: `${config.appUrl}/login`,
      // Only for apps registered as not trusted (skip_consent false), once per user.
      consentPage: `${config.appUrl}/consent`,
      scopes: ['openid', 'profile', 'email', 'offline_access'],
      accessTokenExpiresIn: LOGIN_SERVER_ACCESS_TOKEN_SECONDS,
      // A minute per address each (auth.rate-limit.*): every user behind one office address counts together.
      rateLimit: {
        authorize: { window: 60, max: config.auth.rateLimit.authorize },
        token: { window: 60, max: config.auth.rateLimit.token },
        userinfo: { window: 60, max: config.auth.rateLimit.userinfo },
      },
      allowDynamicClientRegistration: false,
      allowUnauthenticatedClientRegistration: false,
      // The apps and their APIs are registered from SQL (ub.register_client). Better Auth's default: by any logged-in user.
      clientPrivileges: () => false,
      resourcePrivileges: () => false,
      ...(insecureRedirectUri && { allowInsecureRedirectUri: insecureRedirectUri }),
      // What an app's backend needs (docs/auth/external-auth.md): the address, and its roles (auth.external.roles-claim=roles): the
      // ones given in this app (metadata.app, its client id, set by ub.register_client), never the login server's.
      customAccessTokenClaims: async ({ user, metadata }) =>
        user
          ? {
              email: user.email,
              email_verified: user.emailVerified,
              name: user.name,
              roles: typeof metadata?.['app'] === 'string' ? await appRoles(db, user.id, metadata['app']) : [],
            }
          : {},
      schema: {
        oauthClient: {
          modelName: 'oauth_clients',
          fields: {
            clientId: 'client_id',
            clientSecret: 'client_secret',
            clientDiscoveryId: 'client_discovery_id',
            skipConsent: 'skip_consent',
            enableEndSession: 'enable_end_session',
            subjectType: 'subject_type',
            clientCredentialsScopes: 'client_credentials_scopes',
            userId: 'user_id',
            createdAt: 'created_at',
            updatedAt: 'updated_at',
            softwareId: 'software_id',
            softwareVersion: 'software_version',
            softwareStatement: 'software_statement',
            redirectUris: 'redirect_uris',
            postLogoutRedirectUris: 'post_logout_redirect_uris',
            backchannelLogoutUri: 'backchannel_logout_uri',
            backchannelLogoutSessionRequired: 'backchannel_logout_session_required',
            tokenEndpointAuthMethod: 'token_endpoint_auth_method',
            applicationType: 'application_type',
            jwksUri: 'jwks_uri',
            grantTypes: 'grant_types',
            responseTypes: 'response_types',
            requirePKCE: 'require_pkce',
            dpopBoundAccessTokens: 'dpop_bound_access_tokens',
            referenceId: 'reference_id',
          },
        },
        oauthResource: {
          modelName: 'oauth_resources',
          fields: {
            accessTokenTtl: 'access_token_ttl',
            refreshTokenTtl: 'refresh_token_ttl',
            signingAlgorithm: 'signing_algorithm',
            signingKeyId: 'signing_key_id',
            allowedScopes: 'allowed_scopes',
            customClaims: 'custom_claims',
            dpopBoundAccessTokensRequired: 'dpop_bound_access_tokens_required',
            createdAt: 'created_at',
            updatedAt: 'updated_at',
            policyVersion: 'policy_version',
          },
        },
        oauthClientResource: {
          modelName: 'oauth_client_resources',
          fields: { clientId: 'client_id', resourceId: 'resource_id', createdAt: 'created_at' },
        },
        oauthRefreshToken: {
          modelName: 'oauth_refresh_tokens',
          fields: {
            clientId: 'client_id',
            sessionId: 'session_id',
            userId: 'user_id',
            referenceId: 'reference_id',
            authorizationCodeId: 'authorization_code_id',
            requestedUserInfoClaims: 'requested_user_info_claims',
            expiresAt: 'expires_at',
            createdAt: 'created_at',
            rotatedAt: 'rotated_at',
            rotationReplayResponse: 'rotation_replay_response',
            rotationReplayExpiresAt: 'rotation_replay_expires_at',
            authTime: 'auth_time',
          },
        },
        oauthAccessToken: {
          modelName: 'oauth_access_tokens',
          fields: {
            clientId: 'client_id',
            sessionId: 'session_id',
            userId: 'user_id',
            referenceId: 'reference_id',
            authorizationCodeId: 'authorization_code_id',
            requestedUserInfoClaims: 'requested_user_info_claims',
            refreshId: 'refresh_id',
            expiresAt: 'expires_at',
            createdAt: 'created_at',
          },
        },
        oauthConsent: {
          modelName: 'oauth_consents',
          fields: {
            clientId: 'client_id',
            userId: 'user_id',
            referenceId: 'reference_id',
            requestedUserInfoClaims: 'requested_user_info_claims',
            createdAt: 'created_at',
            updatedAt: 'updated_at',
          },
        },
        oauthClientAssertion: {
          modelName: 'oauth_client_assertions',
          fields: { expiresAt: 'expires_at' },
        },
      },
    }),
  ];
}

/** Better Auth's built-in providers, from the settings (the generic OpenID Connect one is a plugin). */
export function socialProviders({ google, microsoft, tiktok, apple, oidc: _, ...others }: LoginProviders): SocialProviders {
  return {
    ...others,
    ...(google && { google: { ...google, prompt: 'select_account' } }),
    ...(microsoft && {
      microsoft: { clientId: microsoft.clientId, clientSecret: microsoft.clientSecret, tenantId: microsoft.tenant },
    }),
    ...(tiktok && { tiktok: { clientKey: tiktok.clientId, clientSecret: tiktok.clientSecret } }),
    ...(apple && { apple: { clientId: apple.clientId, clientSecret: appleClientSecret(apple) } }),
  };
}

/**
 * The login server's `http://localhost` redirect URIs: browsers reach apps over plain HTTP only on the developer's
 * machine, so in the local environment only. Dev mode elsewhere (debugging a deployment) doesn't loosen OAuth there.
 */
export function localRedirectUris(config: Pick<UnobaseConfig, 'environment'>): ((url: URL) => boolean) | undefined {
  if (config.environment !== 'local') return undefined;
  return (url) => url.hostname === 'localhost' || url.hostname === '127.0.0.1';
}

/** The providers that are on, for the login buttons (`GET /api/auth/config`): id and label. */
export function providerList(providers: LoginProviders): { id: string; name: string }[] {
  const names: [string, string][] = oauthProviders().map(([id, { name }]) => [id, name]);
  // Apple's guidelines want its button with the first ones.
  names.splice(2, 0, ['apple', 'Apple']);
  const list = names.filter(([id]) => providers[id as keyof LoginProviders]).map(([id, name]) => ({ id, name }));
  if (providers.oidc) list.push({ id: OIDC_PROVIDER, name: providers.oidc.name });
  return list;
}

export type BetterAuth = ReturnType<typeof createBetterAuth>;
