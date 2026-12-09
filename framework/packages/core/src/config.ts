import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { isOrigin } from './cors.ts';
import { ConfigError, type Env, ENVIRONMENT_NAME, label } from './settings.ts';

export { ConfigError, type Env, ENVIRONMENT_NAME } from './settings.ts';

/**
 * Unobase settings (docs/get-started/configuration.md), by variable: each key of unobase.yaml has its name (src/settings.ts).
 * createBackend gives the files'; from the environment, only UB_ENV and UB_DEV_MODE.
 */
/** A provider's OAuth application: from its console. */
export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

/** The login providers that are on (docs/auth/social-login.md). */
export interface LoginProviders {
  google?: OAuthClient;
  /** `tenant`: `common` (default), `consumers`, `organizations` or a tenant id. */
  microsoft?: OAuthClient & { tenant: string };
  /** Apple's client secret is a JWT the backend signs with this key (`privateKey`: the .p8 file's PEM). */
  apple?: { clientId: string; teamId: string; keyId: string; privateKey: string };
  github?: OAuthClient;
  facebook?: OAuthClient;
  /** Any OpenID Connect provider, found from its issuer's discovery document; `name`: the button's label. */
  oidc?: OAuthClient & { issuer: string; name: string };
}

/**
 * The usual deployments, made by `unobase init` (a `db/seeds/<environment>` folder each, but production: seeds never run
 * there). A project may add its own: any other name that has a `db/seeds/<name>` folder
 * (docs/get-started/configuration.md#dev-mode-and-environment).
 */
export const ENVIRONMENTS = ['local', 'staging', 'production'] as const;
/** A deployment's name: one of {@link ENVIRONMENTS}, or the project's own. */
export type Environment = string;

/** Passkeys' settings (docs/auth/passwordless.md, "The app's identity"). */
export interface Passkeys {
  /** `UB_AUTH_PASSKEYS_RP_ID`: the domain passkeys belong to; default the host of UB_FRONTEND_URL. */
  rpId: string;
  /** `UB_AUTH_PASSKEYS_RP_NAME`: the app's name the device shows; default the RP ID. */
  rpName: string;
  /** The origins a passkey may be used from: UB_FRONTEND_URL and the UB_CORS_ORIGINS on the RP ID's domain. */
  origins: string[];
}

/** Two-factor settings (docs/auth/two-factor.md). */
export interface TwoFactor {
  /** `UB_AUTH_TWO_FACTOR_ISSUER`: the name the authenticator app shows; default the host of UB_FRONTEND_URL. */
  issuer: string;
  /**
   * `UB_AUTH_TWO_FACTOR_REQUIRED_ROLES`: users with one of these roles must pass a second step; their sessions without
   * one only reach /auth/me, /auth/providers, logout, and setting up or passing two-factor.
   */
  requiredRoles: string[];
}

/** The ways to authenticate (docs/auth/authentication.md; docs/auth/external-auth.md). */
export const AUTH_MODES = ['default', 'external'] as const;
export type AuthMode = (typeof AUTH_MODES)[number];

/** External mode's settings (docs/auth/external-auth.md): the login server whose access tokens the backend accepts. */
export interface ExternalAuthSettings {
  /**
   * `UB_AUTH_EXTERNAL_ISSUER`: where the backend reads the login server's discovery document (`/.well-known/openid-configuration`),
   * e.g. `https://login.example.com/realms/company`. The tokens' issuer is the one the document gives (with Keycloak in
   * Docker: the address browsers use, while the backend reaches it at `http://keycloak:8080/…`).
   */
  issuer: string;
  /** `UB_AUTH_EXTERNAL_AUDIENCE`: the tokens must be made for this API (`aud`); tokens for another app are refused. */
  audience: string;
  /** `UB_AUTH_EXTERNAL_CLIENT_ID`: the frontend's public client at the login server, given to it by `GET /auth/config`. */
  clientId: string;
  /**
   * `UB_AUTH_EXTERNAL_ROLES_CLAIM`: where the token has the user's roles, a dotted path (`realm_access.roles` for Keycloak's
   * realm roles, or `groups`). Empty: no roles.
   */
  rolesClaim: string;
  /**
   * `UB_AUTH_EXTERNAL_SCOPE`: what the frontend asks the login server for, given to it by `GET /auth/config`. Default
   * `openid email profile`; a Unobase login server also needs `offline_access` to give refresh tokens
   * (docs/auth/login-server.md).
   */
  scope: string;
}

export interface UnobaseConfig {
  /**
   * `UB_DEV_MODE`: `true` for local development (the Nx serve targets); `false` (default) for everything else,
   * including Docker images in the local environment (docs/get-started/configuration.md#dev-mode-and-environment).
   */
  devMode: boolean;
  /** `UB_ENV`: which deployment (local, staging, production or the project's own); selects `db/seeds/<environment>` (none in production). */
  environment: Environment;
  /** `UB_SERVER_PORT`: HTTP port. */
  port: number;
  /**
   * `UB_FRONTEND_URL`: the frontend's URL, e.g. `https://app.example.com`, for the links in emails (`/verify-email`,
   * `/reset-password`, docs/auth/authentication.md). Required.
   */
  appUrl: string;
  /**
   * `UB_BACKEND_URL`: the API's public URL, where login providers send users back (`/auth/callback/<provider>`,
   * docs/auth/social-login.md). Default: `UB_FRONTEND_URL`, the frontend forwarding `/auth` to the backend (same origin).
   */
  backendUrl: string;
  db: {
    host: string;
    port: number;
    name: string;
    /** The application account (never the owner account). */
    user: string;
    password: string;
    /** Absolute path of the project's `db/` folder (`UB_DB_LOCATION`); empty when not given (config.yaml). */
    location: string;
    /** `db.pool-size`: connections in the pool. */
    poolMax: number;
    /** `db.ssl`: TLS to the database. */
    ssl: DbSsl;
  };
  api: {
    /**
     * Absolute path of the backend's OpenAPI file, its custom endpoints (`UB_OPENAPI_FILE`, docs/database/openapi.md): the
     * backend's own `openapi.yaml`. Optional: the file may not exist.
     */
    spec: string;
  };
  auth: {
    /**
     * `UB_AUTH_MODE`: `default`, the app has its accounts (docs/auth/authentication.md); `external`, a login server has
     * them and the backend accepts its access tokens (docs/auth/external-auth.md). In external mode, the settings below are
     * off and the auth endpoints but `/auth/me` and `/auth/config` answer 404.
     */
    mode: AuthMode;
    /** External mode's settings; null in default mode. */
    external: ExternalAuthSettings | null;
    /**
     * `UB_AUTH_LOGIN_SERVER`: this app is the company's login server too (docs/auth/login-server.md): it signs tokens for
     * the apps registered with `ub_auth.register_client`. Default mode only.
     */
    loginServer: boolean;
    /**
     * `UB_AUTH_RATE_LIMIT` (default true): Better Auth's limits per address (e.g. 30 logins from apps a minute,
     * docs/contributing/limits.md). `false` turns them off: for end-to-end tests whose browsers share one address, never in production.
     */
    rateLimit: boolean;
    /**
     * `UB_AUTH_SECRET`: Better Auth's secret: signs its cookies and tokens (docs/auth/better-auth.md). Required, at least 32
     * characters (not needed in external mode). Changing it logs everyone out.
     */
    secret: string;
    cookieName: string;
    sessionDays: number;
    /** `UB_AUTH_COOKIE_SECURE`: HTTPS-only session cookie. Default: false in dev mode, true otherwise. */
    cookieSecure: boolean;
    /**
     * `UB_AUTH_REQUIRE_VERIFIED_EMAIL`: no session before the email address is confirmed (signup gives none, login
     * answers 403 `email_not_verified`). Default false.
     */
    requireVerifiedEmail: boolean;
    /** `UB_AUTH_PASSWORD_LOGIN`: email and password login (default true); false: the password endpoints answer 404. */
    passwordLogin: boolean;
    /** `UB_AUTH_EMAIL_LOGIN_ENABLED`: login with a code sent by email (docs/auth/passwordless.md). Default false. */
    emailLogin: boolean;
    /** `UB_AUTH_EMAIL_LOGIN_SIGNUP`: an email login for an unknown address creates the account (default true). */
    emailLoginSignup: boolean;
    /** `UB_AUTH_PASSKEYS_ENABLED`: passkeys (docs/auth/passwordless.md), with the app's identity for them. Null when off. */
    passkeys: Passkeys | null;
    /** `UB_AUTH_TWO_FACTOR_ENABLED`: two-factor authentication (docs/auth/two-factor.md). Null when off. */
    twoFactor: TwoFactor | null;
    /** The login providers that are on (docs/auth/social-login.md): each one whose settings are set. */
    providers: LoginProviders;
  };
  /** Settings that do nothing with these (a default mode setting in external mode): logged at start. */
  warnings: string[];
  cors: {
    /**
     * `UB_CORS_ORIGINS`: frontends on another origin allowed to call the API with the session cookie, comma-separated
     * (docs/deploy/README.md). Default: none, the frontend is on the same origin.
     */
    origins: string[];
  };
  realtime: {
    /** `UB_REALTIME_RETENTION_HOURS`: how long events are kept for clients to resume (docs/features/realtime.md). Default 24. */
    retentionHours: number;
  };
  jobs: {
    /** `UB_JOBS_CONCURRENCY`: jobs this instance runs at the same time; 0: none, and no schedules (docs/features/jobs.md). Default 2. */
    concurrency: number;
    /** `UB_JOBS_RETENTION_DAYS`: done and failed jobs are deleted after this many days (docs/features/jobs.md). Default 7. */
    retentionDays: number;
  };
  email: {
    /** `UB_EMAIL_FROM`: the sender, e.g. `My App <no-reply@example.com>`. Required with an SMTP server. */
    from: string;
    /** `UB_EMAIL_SMTP_*` (docs/features/email.md). No host: emails are written to the log instead of being sent. */
    smtp: {
      host: string;
      /** `UB_EMAIL_SMTP_PORT`. Default 587. */
      port: number;
      username: string;
      password: string;
      /** `UB_EMAIL_SMTP_SECURITY`: `starttls` (default, port 587), `tls` (port 465) or `none` (e.g. Mailpit). */
      security: SmtpSecurity;
    };
  };
  storage: {
    type: 'local' | 's3';
    /** `UB_STORAGE_MAX_FILE_SIZE_MB`: the largest file accepted, from 1 to 1024 MB (docs/features/storage.md). Default 10. */
    maxFileSizeMb: number;
    /**
     * `UB_STORAGE_ALLOWED_TYPES`: the content types accepted, comma-separated, `type/subtype` or `type/*` (e.g.
     * `image/*,application/pdf`). Empty (default): any.
     */
    allowedTypes: string[];
    /** Private files in `path`, public files in `path`/public. */
    local: { path: string };
    s3: {
      /** Empty means AWS S3. */
      endpoint: string;
      region: string;
      bucket: string;
      /** `UB_STORAGE_S3_PUBLIC_BUCKET`: public files, read by browsers straight from the storage. Default `<bucket>-public`. */
      publicBucket: string;
      accessKey: string;
      secretKey: string;
      pathStyle: boolean;
      createBucket: boolean;
    };
  };
}

/** `db.ssl`: none, encrypted, or encrypted with the server's certificate checked. */
export const DB_SSL = ['disable', 'require', 'verify-full'] as const;
export type DbSsl = (typeof DB_SSL)[number];

export const SMTP_SECURITY = ['starttls', 'tls', 'none'] as const;
export type SmtpSecurity = (typeof SMTP_SECURITY)[number];

/** An http(s) URL without a trailing slash, query or fragment, as in UB_FRONTEND_URL. */
const APP_URL = /^https?:\/\/[^\s/?#]+(\/[^\s?#]*[^\s?#/])?$/;

/** External mode's settings (docs/auth/external-auth.md); the other UB_AUTH_* settings are default mode's. */
const EXTERNAL_SETTINGS = new Set([
  'UB_AUTH_MODE',
  'UB_AUTH_EXTERNAL_ISSUER',
  'UB_AUTH_EXTERNAL_AUDIENCE',
  'UB_AUTH_EXTERNAL_CLIENT_ID',
  'UB_AUTH_EXTERNAL_ROLES_CLAIM',
  'UB_AUTH_EXTERNAL_SCOPE',
]);

/** `type/subtype` or `type/*`, as in UB_STORAGE_ALLOWED_TYPES. */
const MEDIA_RANGE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/(\*|[a-z0-9][a-z0-9!#$&^_.+-]*)$/;

/**
 * What the backend says at startup when dev mode is on outside the local environment, or null. Allowed there, as the
 * way to debug a deployment, but meant to be short: its error details and API docs are public.
 */
export function devModeWarning(config: Pick<UnobaseConfig, 'devMode' | 'environment'>): string | null {
  if (!config.devMode || config.environment === 'local') return null;
  return (
    `dev mode is on in ${config.environment}: error details and the API docs are public. Turn it off when you are ` +
    'done (UB_DEV_MODE=false). The admin still needs a login here.'
  );
}

/**
 * Reads the configuration. It has no values of its own: each comes from `env` or `defaults` (the project's
 * unobase.yaml), and a setting the backend needs that neither has is a problem, named. A feature switch not written
 * is off; an optional setting not written is not used.
 *
 * @param env the environment, usually `process.env`. An empty value counts as unset.
 * @param defaults values used when a variable is unset: the settings from the project's unobase.yaml.
 * @param options.auth the backend has the auth piece (default true): without it, UB_AUTH_SECRET is optional.
 */
export function loadConfig(
  env: Env = process.env,
  defaults: Env = {},
  options: { auth?: boolean } = {},
): UnobaseConfig {
  const problems: string[] = [];

  const get = (name: string, fallback?: string): string => {
    const value = env[name] || defaults[name] || fallback;
    if (value === undefined || value === '') {
      problems.push(`${label(name)} is required`);
      return '';
    }
    return value;
  };
  const optional = (name: string): string => env[name] || defaults[name] || '';
  const int = (name: string, fallback?: string): number => {
    const raw = get(name, fallback);
    const value = Number(raw);
    if (raw !== '' && (!Number.isInteger(value) || value < 0 || value > 65535)) {
      problems.push(`${label(name)} must be a port number, got: ${raw}`);
    }
    return value;
  };
  const hours = (name: string, fallback?: string): number => {
    const raw = get(name, fallback);
    const value = Number(raw);
    if (raw !== '' && (!Number.isInteger(value) || value < 1 || value > 24 * 365)) {
      problems.push(`${label(name)} must be a number of hours (1 or more), got: ${raw}`);
    }
    return value;
  };
  const range = (name: string, fallback: string | undefined, min: number, max: number, what: string): number => {
    const raw = get(name, fallback);
    const value = Number(raw);
    if (raw !== '' && (!Number.isInteger(value) || value < min || value > max)) {
      problems.push(`${label(name)} must be ${what} (${min} to ${max}), got: ${raw}`);
    }
    return value;
  };
  const bool = (name: string, fallback?: string): boolean => {
    const raw = get(name, fallback).toLowerCase();
    if (raw !== '' && raw !== 'true' && raw !== 'false') {
      problems.push(`${label(name)} must be true or false, got: ${raw}`);
    }
    return raw === 'true';
  };
  /** A feature switch: off when not written. */
  const flag = (name: string): boolean => (optional(name) === '' ? false : bool(name));

  const devMode = bool('UB_DEV_MODE', 'false');
  const corsOrigins = optional('UB_CORS_ORIGINS')
    .split(',')
    .map((o) => o.trim())
    .filter((o) => o !== '');
  for (const origin of corsOrigins) {
    if (!isOrigin(origin)) {
      problems.push(
        `${label('UB_CORS_ORIGINS')}: "${origin}" is not an origin (scheme://host[:port], no path or trailing slash)`,
      );
    }
  }
  const environment = get('UB_ENV', 'local');
  // Not given (the backend's config.yaml): unknown, so neither the seeds folder nor the database is checked.
  const dbLocation = optional('UB_DB_LOCATION') === '' ? '' : resolve(get('UB_DB_LOCATION'));
  if (!(ENVIRONMENTS as readonly string[]).includes(environment)) {
    // The project's own: a seeds folder must exist, so a typo can't silently skip the seeds.
    if (!ENVIRONMENT_NAME.test(environment) || environment === 'shared') {
      problems.push(
        `UB_ENV must be local, staging, production or the project's own (lowercase letters, digits and dashes), got: ${environment}`,
      );
    } else if (dbLocation !== '' && !existsSync(join(dbLocation, 'seeds', environment))) {
      problems.push(
        `UB_ENV: no seeds folder for the environment "${environment}" (${join(dbLocation, 'seeds', environment)}); create it, or use local, staging or production`,
      );
    }
  }

  const storageType = get('UB_STORAGE_TYPE');
  const local = storageType === 'local';
  if (storageType && storageType !== 'local' && storageType !== 's3') {
    problems.push(`${label('UB_STORAGE_TYPE')} must be local or s3, got: ${storageType}`);
  }
  const s3 = storageType === 's3';
  const allowedTypes = optional('UB_STORAGE_ALLOWED_TYPES')
    .split(',')
    .map((type) => type.trim().toLowerCase())
    .filter((type) => type !== '');
  for (const type of allowedTypes) {
    if (!MEDIA_RANGE.test(type)) {
      problems.push(`${label('UB_STORAGE_ALLOWED_TYPES')}: "${type}" is not a content type (type/subtype or type/*)`);
    }
  }
  const bucket = s3 ? get('UB_STORAGE_S3_BUCKET') : optional('UB_STORAGE_S3_BUCKET');

  const appUrl = get('UB_FRONTEND_URL');
  if (appUrl && !APP_URL.test(appUrl)) {
    problems.push(
      `${label('UB_FRONTEND_URL')} must be an http(s) URL without a trailing slash, e.g. https://app.example.com, got: ${appUrl}`,
    );
  }

  const backendUrl = get('UB_BACKEND_URL');
  if (backendUrl && !APP_URL.test(backendUrl)) {
    problems.push(`${label('UB_BACKEND_URL')} must be an http(s) URL without a trailing slash, got: ${backendUrl}`);
  }

  // A provider is on when any of its settings is set; then all of them are required (docs/auth/social-login.md).
  const provider = <K extends string>(prefix: string, keys: readonly K[]): Record<K, string> | undefined => {
    const names = keys.map(
      (key) => `UB_AUTH_PROVIDERS_${prefix}_${key.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`,
    );
    if (names.every((name) => optional(name) === '')) return undefined;
    return Object.fromEntries(keys.map((key, i) => [key, get(names[i]!)])) as Record<K, string>;
  };
  const oauth = ['clientId', 'clientSecret'] as const;
  const authMode = get('UB_AUTH_MODE');
  if (authMode && !(AUTH_MODES as readonly string[]).includes(authMode)) {
    problems.push(`${label('UB_AUTH_MODE')} must be one of ${AUTH_MODES.join(', ')}, got: ${authMode}`);
  }
  const external = authMode === 'external';
  // Default mode's settings, required when the backend has the auth piece; else switches, off when not written.
  const accounts = !external && options.auth !== false;
  const authBool = (name: string) => (accounts ? bool(name) : flag(name));

  const providers: LoginProviders = {};
  const google = provider('GOOGLE', oauth);
  if (google) providers.google = google;
  const microsoft = provider('MICROSOFT', oauth);
  if (microsoft) providers.microsoft = { ...microsoft, tenant: get('UB_AUTH_PROVIDERS_MICROSOFT_TENANT') };
  const apple = provider('APPLE', ['clientId', 'teamId', 'keyId', 'privateKey'] as const);
  if (apple) providers.apple = { ...apple, privateKey: apple.privateKey.replaceAll('\\n', '\n') };
  const github = provider('GITHUB', oauth);
  if (github) providers.github = github;
  const facebook = provider('FACEBOOK', oauth);
  if (facebook) providers.facebook = facebook;
  const oidc = provider('OIDC', ['issuer', 'clientId', 'clientSecret'] as const);
  if (oidc) {
    if (oidc.issuer && !APP_URL.test(oidc.issuer)) {
      problems.push(
        `${label('UB_AUTH_PROVIDERS_OIDC_ISSUER')} must be an http(s) URL without a trailing slash, got: ${oidc.issuer}`,
      );
    }
    providers.oidc = { ...oidc, name: get('UB_AUTH_PROVIDERS_OIDC_NAME') };
  }
  const passwordLogin = authBool('UB_AUTH_PASSWORD_LOGIN');
  // Default mode's features: off in external mode, their settings not read (a warning lists them).
  const emailLogin = !external && flag('UB_AUTH_EMAIL_LOGIN_ENABLED');
  const noLogin = !passwordLogin && optional('UB_AUTH_PASSWORD_LOGIN') !== '';
  if (accounts && noLogin && !emailLogin && Object.keys(providers).length === 0) {
    problems.push(
      `${label('UB_AUTH_PASSWORD_LOGIN')} false needs another way to log in: a login provider (docs/auth/social-login.md) or ` +
        'auth.email-login.enabled (docs/auth/passwordless.md)',
    );
  }

  let passkeys: Passkeys | null = null;
  if (!external && flag('UB_AUTH_PASSKEYS_ENABLED') && APP_URL.test(appUrl)) {
    const appHost = new URL(appUrl).hostname;
    const rpId = get('UB_AUTH_PASSKEYS_RP_ID').toLowerCase();
    // A passkey works on its domain and the subdomains: the RP ID is the app's host or a parent domain of it.
    const onDomain = (host: string) => host === rpId || host.endsWith(`.${rpId}`);
    if (rpId && !onDomain(appHost)) {
      problems.push(
        `${label('UB_AUTH_PASSKEYS_RP_ID')} must be the host of frontend.url or a parent domain of it, got: ${rpId}`,
      );
    }
    const origins = [
      appUrl,
      ...corsOrigins.filter((o) => o !== appUrl && isOrigin(o) && onDomain(new URL(o).hostname)),
    ];
    passkeys = { rpId, rpName: get('UB_AUTH_PASSKEYS_RP_NAME'), origins };
  }

  let twoFactor: TwoFactor | null = null;
  const requiredRoles = optional('UB_AUTH_TWO_FACTOR_REQUIRED_ROLES')
    .split(',')
    .map((role) => role.trim())
    .filter((role) => role !== '');
  if (!external && flag('UB_AUTH_TWO_FACTOR_ENABLED')) {
    twoFactor = { issuer: get('UB_AUTH_TWO_FACTOR_ISSUER'), requiredRoles };
  } else if (requiredRoles.length > 0) {
    problems.push(`${label('UB_AUTH_TWO_FACTOR_REQUIRED_ROLES')} needs auth.two-factor.enabled`);
  }

  const authSecret = external || options.auth === false ? optional('UB_AUTH_SECRET') : get('UB_AUTH_SECRET');
  if (authSecret && authSecret.length < 32) {
    problems.push(`${label('UB_AUTH_SECRET')} must have at least 32 characters (e.g. openssl rand -base64 32)`);
  }

  let externalAuth: ExternalAuthSettings | null = null;
  const warnings: string[] = [];
  if (external) {
    const issuer = get('UB_AUTH_EXTERNAL_ISSUER');
    if (issuer && !APP_URL.test(issuer)) {
      problems.push(
        `${label('UB_AUTH_EXTERNAL_ISSUER')} must be an http(s) URL without a trailing slash, got: ${issuer}`,
      );
    }
    externalAuth = {
      issuer,
      audience: get('UB_AUTH_EXTERNAL_AUDIENCE'),
      clientId: get('UB_AUTH_EXTERNAL_CLIENT_ID'),
      rolesClaim: optional('UB_AUTH_EXTERNAL_ROLES_CLAIM'),
      scope: get('UB_AUTH_EXTERNAL_SCOPE').trim().split(/\s+/).filter(Boolean).join(' '),
    };
    if (externalAuth.scope && !externalAuth.scope.split(' ').includes('openid')) {
      problems.push(`${label('UB_AUTH_EXTERNAL_SCOPE')} must include openid, got: ${externalAuth.scope}`);
    }
    if (flag('UB_AUTH_LOGIN_SERVER')) {
      problems.push(`${label('UB_AUTH_LOGIN_SERVER')} needs default mode: the login server has its own accounts`);
    }
    // Only what the environment sets: a project's local defaults may turn on default mode's features.
    const ignored = Object.keys(env)
      .filter(
        (name) =>
          name.startsWith('UB_AUTH_') &&
          env[name] &&
          !EXTERNAL_SETTINGS.has(name) &&
          name !== 'UB_AUTH_SECRET' &&
          name !== 'UB_AUTH_LOGIN_SERVER',
      )
      .sort();
    if (ignored.length > 0) {
      warnings.push(`external mode (docs/auth/external-auth.md) ignores ${ignored.join(', ')}`);
    }
  } else {
    for (const name of EXTERNAL_SETTINGS) {
      if (name !== 'UB_AUTH_MODE' && optional(name) !== '') problems.push(`${label(name)} needs auth.mode: external`);
    }
  }

  const rateLimit = authBool('UB_AUTH_RATE_LIMIT');
  if (accounts && !rateLimit && environment !== 'local') {
    warnings.push(`${label('UB_AUTH_RATE_LIMIT')} false: no limit on login attempts (for tests only)`);
  }

  const dbSsl = get('UB_DB_SSL');
  if (dbSsl && !(DB_SSL as readonly string[]).includes(dbSsl)) {
    problems.push(`${label('UB_DB_SSL')} must be one of ${DB_SSL.join(', ')}, got: ${dbSsl}`);
  }

  // Without a server, emails only go to the log: none of the server's settings is used.
  const smtpHost = optional('UB_EMAIL_SMTP_HOST');
  const smtpSecurity = smtpHost ? get('UB_EMAIL_SMTP_SECURITY') : optional('UB_EMAIL_SMTP_SECURITY');
  if (smtpSecurity && !(SMTP_SECURITY as readonly string[]).includes(smtpSecurity)) {
    problems.push(
      `${label('UB_EMAIL_SMTP_SECURITY')} must be one of ${SMTP_SECURITY.join(', ')}, got: ${smtpSecurity}`,
    );
  }
  const emailFrom = smtpHost ? get('UB_EMAIL_FROM') : optional('UB_EMAIL_FROM');

  const config: UnobaseConfig = {
    devMode,
    environment,
    port: int('UB_SERVER_PORT'),
    appUrl,
    backendUrl,
    db: {
      host: get('UB_DB_HOST'),
      port: int('UB_DB_PORT'),
      name: get('UB_DB_NAME'),
      user: get('UB_DB_APP_USER'),
      password: get('UB_DB_APP_PASSWORD'),
      location: dbLocation,
      poolMax: range('UB_DB_POOL_SIZE', undefined, 1, 1000, 'a number of connections'),
      ssl: dbSsl as DbSsl,
    },
    api: {
      // The backend's own spec, its main.ts gives it; none: the framework's endpoints only.
      spec: optional('UB_OPENAPI_FILE') ? resolve(optional('UB_OPENAPI_FILE')) : '',
    },
    auth: {
      mode: external ? 'external' : 'default',
      external: externalAuth,
      loginServer: !external && flag('UB_AUTH_LOGIN_SERVER'),
      rateLimit,
      secret: authSecret,
      cookieName: 'unobase_session',
      sessionDays: 30,
      cookieSecure: authBool('UB_AUTH_COOKIE_SECURE'),
      requireVerifiedEmail: !external && flag('UB_AUTH_REQUIRE_VERIFIED_EMAIL'),
      passwordLogin: !external && passwordLogin,
      emailLogin: !external && emailLogin,
      emailLoginSignup: emailLogin && bool('UB_AUTH_EMAIL_LOGIN_SIGNUP'),
      passkeys: external ? null : passkeys,
      twoFactor: external ? null : twoFactor,
      providers: external ? {} : providers,
    },
    warnings,
    cors: { origins: corsOrigins },
    realtime: {
      retentionHours: hours('UB_REALTIME_RETENTION_HOURS'),
    },
    jobs: {
      concurrency: range('UB_JOBS_CONCURRENCY', undefined, 0, 100, 'a number of jobs'),
      retentionDays: range('UB_JOBS_RETENTION_DAYS', undefined, 1, 3650, 'a number of days'),
    },
    email: {
      from: emailFrom,
      smtp: {
        host: smtpHost,
        port: smtpHost ? int('UB_EMAIL_SMTP_PORT') : 0, // no server: not used
        username: optional('UB_EMAIL_SMTP_USERNAME'),
        password: optional('UB_EMAIL_SMTP_PASSWORD'),
        security: smtpSecurity as SmtpSecurity,
      },
    },
    storage: {
      type: storageType === 's3' ? 's3' : 'local',
      maxFileSizeMb: range('UB_STORAGE_MAX_FILE_SIZE_MB', undefined, 1, 1024, 'a number of MB'),
      allowedTypes,
      local: { path: local ? resolve(get('UB_STORAGE_LOCAL_PATH')) : '' },
      s3: {
        endpoint: optional('UB_STORAGE_S3_ENDPOINT'),
        region: s3 ? get('UB_STORAGE_S3_REGION') : optional('UB_STORAGE_S3_REGION'),
        bucket,
        publicBucket: s3 ? get('UB_STORAGE_S3_PUBLIC_BUCKET') : optional('UB_STORAGE_S3_PUBLIC_BUCKET'),
        accessKey: s3 ? get('UB_STORAGE_S3_ACCESS_KEY') : optional('UB_STORAGE_S3_ACCESS_KEY'),
        secretKey: s3 ? get('UB_STORAGE_S3_SECRET_KEY') : optional('UB_STORAGE_S3_SECRET_KEY'),
        pathStyle: s3 ? bool('UB_STORAGE_S3_PATH_STYLE') : flag('UB_STORAGE_S3_PATH_STYLE'),
        createBucket: flag('UB_STORAGE_S3_CREATE_BUCKET'),
      },
    },
  };

  if (problems.length > 0) {
    throw new ConfigError(problems);
  }
  return config;
}
