import { oauthProvider } from '@better-auth/oauth-provider';
import { getAuthenticatorName, passkey } from '@better-auth/passkey';
import type { Db, UnobaseConfig } from '@unobase/core';
import { browserLocale, canonicalLocale, logError, ofRequest, type Sql, warnSeldom } from '@unobase/core/internal';
import { type AuthContext, betterAuth, type BetterAuthPlugin } from 'better-auth';
import { APIError } from 'better-auth/api';
import { admin, bearer, customSession, emailOTP, genericOAuth, jwt, oneTimeToken, twoFactor } from 'better-auth/plugins';
import { PostgresJSDialect } from 'kysely-postgres-js';

import { askingApp } from './asking-app.ts';
import { named, withNames } from './names.ts';
import { passwords, type VerifyOldPassword } from './passwords.ts';
import { OIDC_PROVIDER, socialProviders } from './providers.ts';
import {
  type AuthEvents, authRules, isBanned, PASSWORD_LOCK, PASSWORD_LOGINS, type RequestSession,
  RESET_PASSWORD_SECONDS, rolesIn, twoFactorMissing,
} from './rules.ts';
import { unobasePlugin } from './unobase-plugin.ts';

/** How long a login at a provider may take, in seconds: as long as its row in `ub.verifications` lasts. */
const PROVIDER_LOGIN_SECONDS = 10 * 60;

/** How long a login waits for its second step, in seconds (docs/auth/two-factor.md). */
const TWO_FACTOR_TICKET_SECONDS = 5 * 60;

/**
 * The login server's access tokens live 5 minutes: the longest an app keeps a user after a logout, when it has no
 * back-channel logout.
 */
const LOGIN_SERVER_ACCESS_TOKEN_SECONDS = 5 * 60;

/**
 * How long a refresh token used again gets the same answer: the page was reloaded, or lost the network, before it had the
 * first. Later, it is a stolen one for Better Auth, which ends the app's refresh tokens on all the user's devices.
 */
const REFRESH_AGAIN_SECONDS = 30;

/**
 * The browser's address, as the backend found it (`client-address-header`, else the connection's), on each
 * request handed to Better Auth, its limits counted per its value. Set by the backend only: the browser's own is replaced.
 */
export const CLIENT_ADDRESS_HEADER = 'x-unobase-client-address';

/** How long an email login's code works, in seconds, and how many wrong tries kill it (docs/auth/passwordless.md). */
const EMAIL_LOGIN_SECONDS = 15 * 60;
const EMAIL_LOGIN_ATTEMPTS = 5;

/** A user's locale (docs/features/translations.md): the app gives it, at signup or later. Null: none. */
const LOCALE = {
  type: 'string',
  required: false,
  validator: {
    input: {
      '~standard': {
        version: 1,
        vendor: 'unobase',
        validate: (value: unknown) => {
          const locale = value === null ? null : canonicalLocale(value);
          return locale === undefined ? { issues: [{ message: 'locale must be a locale, e.g. fr or fr-CA' }] } : { value: locale };
        },
      },
    },
  },
} as const;

export interface BetterAuthParts {
  /** The project's plugins (docs/auth/plugins.md). */
  plugins?: readonly BetterAuthPlugin[];
  /** Checks the passwords of the users brought over (docs/auth/existing-users.md). */
  verifyOldPassword?: VerifyOldPassword | undefined;
  /** Serve what an admin does with the users, `/admin/*`: where the admin feature is (docs/features/admin.md). */
  admin?: boolean;
}

/**
 * Better Auth (docs/auth/better-auth.md), on its own tables, in the schema `ub` with uuid ids and our names (names.ts;
 * framework/packages/core/sql/migrations V1 and V2), through the app's own postgres.js pool. Its endpoints are served
 * as they are, for its own clients; what Unobase adds to them is in rules.ts.
 */
export function createBetterAuth(
  sql: Sql,
  config: UnobaseConfig,
  db: Db,
  events: AuthEvents,
  parts: BetterAuthParts = {},
) {
  const auth = config.auth;
  const providers = auth.providers;
  const context = async (): Promise<AuthContext> => (await instance.$context) as unknown as AuthContext;
  // By its cookie or its Bearer token, as Better Auth reads them. Nothing else: a plugin would count an API key twice.
  const sessionOf = (headers: Headers) =>
    instance.api.getSession({
      headers: new Headers([...headers].filter(([name]) => name === 'cookie' || name === 'authorization')),
      query: { disableRefresh: true },
    }) as Promise<RequestSession | null>;
  const rules = authRules(db, config, events, context, sessionOf);
  const { login, signup } = auth.rateLimit;
  // The roles and bans, on every backend: a banned user logs in nowhere.
  const adminPlugin = withNames(admin());
  const adminPaths = Object.values(adminPlugin.endpoints).map((endpoint) => endpoint.path);
  const instance = betterAuth({
    baseURL: config.backendUrl,
    disabledPaths: [...NOT_SERVED, ...(parts.admin ? [] : adminPaths), ...(auth.passwordLogin ? [] : PASSWORD_PATHS)],
    secret: auth.secret,
    trustedOrigins: [
      config.appUrl,
      config.backendUrl,
      ...config.cors.origins,
      // Apple sends the user back with a POST from its own page.
      ...(providers.apple ? ['https://appleid.apple.com'] : []),
    ],
    // Errors of a provider's login that isn't known (any more), so neither is its app: the main one's login page,
    // ?error=<code>. The others go to the asking app's (rules.ts).
    // Those that aren't Better Auth's (no database, a bug): thrown, and answered as the backend's others.
    onAPIError: { errorURL: `${config.appUrl}/login`, throw: true },
    telemetry: { enabled: false },
    logger: {
      level: 'error',
      log: (_level, message, ...more) => {
        const error = more.find((e) => e instanceof Error);
        if (error) logError(`auth${ofRequest()}`, error);
        else warnSeldom(`auth ${message}`, `auth: ${message}`);
      },
    },
    // A sign-up that fails halfway leaves nothing: Better Auth's own choice when it opens the PostgreSQL connection itself.
    database: { dialect: new PostgresJSDialect({ postgres: sql }), type: 'postgres', schemaName: 'ub', transaction: true },
    advanced: {
      // Better Auth reads 100 rows at most, all it then ends of a user's sessions: their open connections would stay a while.
      database: { generateId: 'uuid', defaultFindManyLimit: 10_000 },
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
        // Better Auth's own: 5 minutes, half of the login's.
        state: { attributes: { maxAge: PROVIDER_LOGIN_SECONDS } },
      },
    },
    session: {
      ...named('session'),
      expiresIn: auth.sessionDays * 24 * 60 * 60,
      // The session passed a second step (docs/auth/two-factor.md): set by rules.ts, never by a request.
      additionalFields: {
        twoFactor: { type: 'boolean', required: false, defaultValue: false, input: false, fieldName: 'two_factor' },
      },
    },
    user: { ...named('user'), ...rules.user, additionalFields: { locale: LOCALE } },
    account: {
      ...named('account'),
      // Linking a provider to an existing user with the same email: only when the provider vouches for the email and
      // the user's own email is verified (docs/auth/social-login.md, "Linking accounts"). The last way to log in can't be
      // removed: rules.ts tells which one is. The provider's access and refresh tokens are encrypted with auth.secret.
      accountLinking: { enabled: true, trustedProviders: [], allowDifferentEmails: false, allowUnlinkingAll: true },
      encryptOAuthTokens: true,
    },
    verification: named('verification'),
    rateLimit: {
      ...named('rateLimit'),
      // auth.rate-limit.enabled, outside the local environment: not Better Auth's default (NODE_ENV production).
      enabled: auth.rateLimit.enabled,
      storage: 'database',
      // A minute per address (docs/auth/login-server.md, "Limits per address"), instead of Better Auth's own numbers.
      customRules: Object.fromEntries([
        ...LOGIN_PATHS.map((path) => [path, { window: 60, max: login }]),
        ...SIGNUP_PATHS.map((path) => [path, { window: 60, max: signup }]),
        // No path: Better Auth deletes the rows older than its longest rule, and the lock's (rules.ts) must last.
        ['password-tries', PASSWORD_LOCK],
      ]),
    },
    socialProviders: socialProviders(auth),
    emailAndPassword: {
      enabled: auth.passwordLogin,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      requireEmailVerification: auth.requireVerifiedEmail,
      autoSignIn: !auth.requireVerifiedEmail,
      resetPasswordTokenExpiresIn: RESET_PASSWORD_SECONDS,
      revokeSessionsOnPasswordReset: true,
      password: passwords(db, parts.verifyOldPassword),
      ...rules.emailAndPassword,
    },
    emailVerification: rules.emailVerification,
    databaseHooks: rules.databaseHooks,
    hooks: rules.hooks,
    plugins: [
      // The signed token only, in the header of the answers that set the cookie. A page's scripts can read the one of
      // get-session and list-sessions: accepted too, it would give them what the HttpOnly cookie keeps from them.
      bearer({ requireSignature: true }),
      adminPlugin,
      // The roles as a list (docs/auth/authentication.md, "Roles"), in `/api/auth/get-session` and for each request.
      customSession(async ({ user, session }) => ({ user: { ...user, roles: rolesIn((user as { role?: string | null }).role) }, session })),
      // Token mode (docs/auth/social-login.md): the callback's session becomes a one-time code, exchanged by the client.
      oneTimeToken({ expiresIn: 1, storeToken: 'hashed', disableClientRequest: true }),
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
              sendVerificationOTP: async ({ email, otp }, ctx) => {
                const app = await askingApp(config, { headers: ctx?.headers });
                const link = `${app.url}/email-login?${new URLSearchParams({ email, code: otp })}`;
                // Without an account, the app had nowhere to say the locale: the browser's.
                const locale = browserLocale(ctx?.headers?.get('accept-language'), Object.keys(config.translations));
                await db.sql`
                  SELECT ub.send_email_login_email(${email}, ${link}, ${otp},
                    CASE WHEN NOT EXISTS (SELECT FROM ub.users WHERE email = ${email}) THEN CAST(${locale} AS text) END, ${app.name})`;
              },
            }),
          ]
        : []),
      // Passkeys (docs/auth/passwordless.md): user verification required, discoverable (no email to type at login), no
      // attestation.
      ...(auth.passkeys
        ? [
            withNames(passkey({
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
            })),
          ]
        : []),
      // Two-factor (docs/auth/two-factor.md): an authenticator app's codes (TOTP) and 10 recovery codes, both encrypted with
      // auth.secret. A login by password or by an emailed code waits for its second step.
      ...(auth.twoFactor
        ? [
            alsoAfterEmailCode(withNames(twoFactor({
              issuer: auth.twoFactor.issuer,
              allowPasswordless: true,
              twoFactorCookieMaxAge: TWO_FACTOR_TICKET_SECONDS,
              totpOptions: { digits: 6, period: 30 },
              backupCodeOptions: { amount: 10, length: 10 },
            }))),
          ]
        : []),
      ...(auth.loginServer ? loginServerPlugins(config) : []),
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
                  requireEmailVerification: auth.requireVerifiedEmail,
                },
              ],
            }),
          ]
        : []),
      // The project's plugins build on the others. Typed as none, for the types of the endpoints we call.
      ...((parts.plugins ?? []).map(withNames) as []),
      // Last so we see any session a project plugin supplied.
      withNames(unobasePlugin(config, db)),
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

/** Those of a password, not served with `auth.password-login: false`. */
const PASSWORD_PATHS = [
  ...Object.keys(PASSWORD_LOGINS),
  '/sign-up/email',
  '/request-password-reset',
  '/reset-password',
  '/change-password',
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
function loginServerPlugins(config: UnobaseConfig) {
  const insecureRedirectUri = localRedirectUris(config);
  const requiredRoles = config.auth.twoFactor?.requiredRoles ?? [];
  return [
    withNames(jwt({
      disableSettingJwtHeader: true,
      jwks: { keyPairConfig: { alg: 'RS256', modulusLength: 2048 } },
    })),
    withNames(oauthProvider({
      loginPage: `${config.appUrl}/login`,
      // Only for apps registered as not trusted (skipConsent false), once per user.
      consentPage: `${config.appUrl}/consent`,
      // Into no app without the second step the user's role requires: the login page, where they set it up.
      ...(requiredRoles.length > 0 && {
        postLogin: {
          page: `${config.appUrl}/login`,
          shouldRedirect: ({ user, session }) => twoFactorMissing(user, session, requiredRoles),
          consentReferenceId: () => undefined,
        },
      }),
      scopes: ['openid', 'profile', 'email', 'offline_access'],
      accessTokenExpiresIn: LOGIN_SERVER_ACCESS_TOKEN_SECONDS,
      refreshTokenReuseInterval: REFRESH_AGAIN_SECONDS,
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
      // What an app's backend needs (docs/auth/external-auth.md), as far as the app asked for it. Its roles are its own.
      customAccessTokenClaims: ({ user, scopes }) => {
        if (!user) return {};
        // An app's refresh token outlives the sessions a ban ends.
        if (isBanned(user)) throw new APIError('BAD_REQUEST', { error: 'invalid_grant' });
        return {
          ...(scopes.includes('email') && { email: user.email, email_verified: user.emailVerified }),
          ...(scopes.includes('profile') && { name: user.name }),
        };
      },
    })),
  ];
}

/**
 * The login server's `http://localhost` redirect URIs: browsers reach apps over plain HTTP only on the developer's
 * machine, so in the local environment only. Dev mode elsewhere (debugging a deployment) doesn't loosen OAuth there.
 */
function localRedirectUris(config: Pick<UnobaseConfig, 'environment'>): ((url: URL) => boolean) | undefined {
  if (config.environment !== 'local') return undefined;
  return (url) => url.hostname === 'localhost' || url.hostname === '127.0.0.1';
}

export type BetterAuth = ReturnType<typeof createBetterAuth>;
