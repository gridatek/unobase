import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { type EmailTemplates, readEmailTemplates } from './email-templates.ts';
import { isOrigin } from './cors.ts';
import { BODY_SIZE_KB, ConfigError, type Env, ENVIRONMENT_NAME } from './settings.ts';

export { ConfigError, type Env, ENVIRONMENT_NAME } from './settings.ts';

/**
 * Unobase settings (docs/get-started/configuration.md), by key, as unobase.yaml writes them (src/settings.ts).
 * createUnobase gives the file's; from the environment, only UB_ENV and UB_DEV_MODE.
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
  /** `auth.passkeys.rp-id`: the domain passkeys belong to; default the host of frontend.url. */
  rpId: string;
  /** `auth.passkeys.rp-name`: the app's name the device shows; default the RP ID. */
  rpName: string;
  /** The origins a passkey may be used from: frontend.url and the cors-origins on the RP ID's domain. */
  origins: string[];
}

/** Two-factor settings (docs/auth/two-factor.md). */
export interface TwoFactor {
  /** `auth.two-factor.issuer`: the name the authenticator app shows; default the host of frontend.url. */
  issuer: string;
  /**
   * `auth.two-factor.required-roles`: users with one of these roles must pass a second step; their sessions without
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
   * `auth.external.issuer`: where the backend reads the login server's discovery document (`/.well-known/openid-configuration`),
   * e.g. `https://login.example.com/realms/company`. The tokens' issuer is the one the document gives (with Keycloak in
   * Docker: the address browsers use, while the backend reaches it at `http://keycloak:8080/…`).
   */
  issuer: string;
  /** `auth.external.audience`: the tokens must be made for this API (`aud`); tokens for another app are refused. */
  audience: string;
  /** `auth.external.client-id`: the frontend's public client at the login server, given to it by `GET /auth/config`. */
  clientId: string;
  /**
   * `auth.external.roles-claim`: where the token has the user's roles, a dotted path (`realm_access.roles` for Keycloak's
   * realm roles, or `groups`). Empty: no roles.
   */
  rolesClaim: string;
  /**
   * `auth.external.scope`: what the frontend asks the login server for, given to it by `GET /auth/config`. Default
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
  /** `backend.port`: HTTP port. */
  port: number;
  /** `backend.max-body-size-kb`: the largest body of the framework's routes and of the described ones, from 1 to 102400 KB. */
  maxBodySizeKb: number;
  /**
   * `frontend.url`: the frontend's URL, e.g. `https://app.example.com`, for the links in emails (`/verify-email`,
   * `/reset-password`, docs/auth/authentication.md). Required.
   */
  appUrl: string;
  /**
   * `backend.url`: the API's public URL, where login providers send users back (`/auth/callback/<provider>`,
   * docs/auth/social-login.md). Default: `frontend.url`, the frontend forwarding `/auth` to the backend (same origin).
   */
  backendUrl: string;
  /**
   * `backend.client-address-header`, lowercase: behind a proxy, the header where it puts the browser's address, for the
   * limits per address (docs/auth/login-server.md, "Limits per address"). '': the connection's address.
   */
  clientAddressHeader: string;
  db: {
    host: string;
    port: number;
    name: string;
    /** The application account (never the owner account). */
    user: string;
    password: string;
    /** Absolute path of the project's `db/` folder (`db.location`); empty when not given (config.yaml). */
    location: string;
    /** `db.pool-size`: connections in the pool. */
    poolMax: number;
    /** `db.ssl`: TLS to the database. */
    ssl: DbSsl;
  };
  api: {
    /**
     * Absolute path of the backend's OpenAPI file, its custom endpoints (`openapi.file`, docs/database/openapi.md): the
     * backend's own `openapi.yaml`. Optional: the file may not exist.
     */
    spec: string;
  };
  auth: {
    /**
     * `auth.mode`: `default`, the app has its accounts (docs/auth/authentication.md); `external`, a login server has
     * them and the backend accepts its access tokens (docs/auth/external-auth.md). In external mode, the settings below are
     * off and the auth endpoints but `/auth/me` and `/auth/config` answer 404.
     */
    mode: AuthMode;
    /** External mode's settings; null in default mode. */
    external: ExternalAuthSettings | null;
    /**
     * `auth.login-server`: this app is the company's login server too (docs/auth/login-server.md): it signs tokens for
     * the apps registered with `ub_auth.register_client`. Default mode only.
     */
    loginServer: boolean;
    /**
     * `auth.rate-limit`: the limits per address (docs/auth/login-server.md, "Limits per address"). `enabled`:
     * `auth.rate-limit.enabled`, as written, whatever NODE_ENV (a local file turns it off: a machine's browsers share
     * one address). Then requests a minute per address and route: the backend's own login attempts and signups (with
     * the emails asked), counted by the backend; Better Auth's: an app's logins, tokens (made and refreshed), the user
     * read by apps.
     */
    rateLimit: { enabled: boolean; login: number; signup: number; authorize: number; token: number; userinfo: number };
    /**
     * `auth.secret`: Better Auth's secret: signs its cookies and tokens (docs/auth/better-auth.md). Required, at least 32
     * characters (not needed in external mode). Changing it logs everyone out.
     */
    secret: string;
    cookieName: string;
    sessionDays: number;
    /** `auth.cookie-secure`: HTTPS-only session cookie. Default: false in dev mode, true otherwise. */
    cookieSecure: boolean;
    /**
     * `auth.require-verified-email`: no session before the email address is confirmed (signup gives none, login
     * answers 403 `email_not_verified`). Default false.
     */
    requireVerifiedEmail: boolean;
    /** `auth.password-login`: email and password login (default true); false: the password endpoints answer 404. */
    passwordLogin: boolean;
    /** `auth.email-login.enabled`: login with a code sent by email (docs/auth/passwordless.md). Default false. */
    emailLogin: boolean;
    /** `auth.email-login.signup`: an email login for an unknown address creates the account (default true). */
    emailLoginSignup: boolean;
    /** `auth.passkeys.enabled`: passkeys (docs/auth/passwordless.md), with the app's identity for them. Null when off. */
    passkeys: Passkeys | null;
    /** `auth.two-factor.enabled`: two-factor authentication (docs/auth/two-factor.md). Null when off. */
    twoFactor: TwoFactor | null;
    /** The login providers that are on (docs/auth/social-login.md): each one whose settings are set. */
    providers: LoginProviders;
  };
  /** Settings that do nothing with these (a default mode setting in external mode): logged at start. */
  warnings: string[];
  cors: {
    /**
     * The origins allowed to call the API with the session cookie (docs/deploy/README.md): `cors-origins`', then
     * `frontend.url`'s and `admin-frontend.url`'s when they differ from `backend.url`'s. Empty: all on its origin.
     */
    origins: string[];
  };
  /**
   * The admin page (docs/features/admin.md). `admin-frontend.url`: where it is when hosted on its own, its origin
   * allowed (in cors.origins); empty: at this backend's /admin/. `admin-frontend.auth-client-id`: external mode, its own
   * client at the login server (its config.json's authClientId); empty: the backend's.
   */
  adminFrontend: { url: string; authClientId: string };
  realtime: {
    /** `realtime.retention-hours`: how long events are kept for clients to resume (docs/features/realtime.md). Default 24. */
    retentionHours: number;
  };
  jobs: {
    /** `jobs.concurrency`: jobs this instance runs at the same time; 0: none, and no schedules (docs/features/jobs.md). Default 2. */
    concurrency: number;
    /** `jobs.retention-days`: done and failed jobs are deleted after this many days (docs/features/jobs.md). Default 7. */
    retentionDays: number;
  };
  email: {
    templates?: EmailTemplates;
    /** `email.from`: the sender, e.g. `My App <no-reply@example.com>`. Required with an SMTP server. */
    from: string;
    /** `email.smtp.*` (docs/features/email.md). No host: emails are written to the log instead of being sent. */
    smtp: {
      host: string;
      /** `email.smtp.port`. Default 587. */
      port: number;
      username: string;
      password: string;
      /** `email.smtp.security`: `starttls` (default, port 587), `tls` (port 465) or `none` (e.g. Mailpit). */
      security: SmtpSecurity;
    };
  };
  storage: {
    type: 'local' | 's3';
    /** `storage.max-file-size-mb`: the largest file accepted, from 1 to 1024 MB (docs/features/storage.md). Default 10. */
    maxFileSizeMb: number;
    /**
     * `storage.allowed-types`: the content types accepted, comma-separated, `type/subtype` or `type/*` (e.g.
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
      /** `storage.s3.public-bucket`: public files, read by browsers straight from the storage. Default `<bucket>-public`. */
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

/** An http(s) URL without a trailing slash, query or fragment, as in frontend.url. */
const APP_URL = /^https?:\/\/[^\s/?#]+(\/[^\s?#]*[^\s?#/])?$/;

/** External mode's settings (docs/auth/external-auth.md); the other auth.* settings are default mode's. */
const EXTERNAL_SETTINGS = new Set([
  'auth.mode',
  'auth.external.issuer',
  'auth.external.audience',
  'auth.external.client-id',
  'auth.external.roles-claim',
  'auth.external.scope',
]);

/** `type/subtype` or `type/*`, as in storage.allowed-types. */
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
 * Reads the configuration. It has no values of its own: each comes from `settings` or `defaults`, by key
 * (`backend.port`), and a setting the backend needs that neither has is a problem, named. A feature switch not written
 * is off; an optional setting not written is not used.
 *
 * @param settings by key, with `UB_ENV` and `UB_DEV_MODE` (the environment's, the only variables read). An empty
 *   value counts as unset.
 * @param defaults used when `settings` doesn't have a key.
 * @param options.auth the backend has the auth feature (default true): without it, auth.secret is optional.
 */
export function loadConfig(
  settings: Env,
  defaults: Env = {},
  options: { auth?: boolean } = {},
): UnobaseConfig {
  const problems: string[] = [];

  const get = (name: string, fallback?: string): string => {
    const value = settings[name] || defaults[name] || fallback;
    if (value === undefined || value === '') {
      problems.push(`${name} is required`);
      return '';
    }
    return value;
  };
  const optional = (name: string): string => settings[name] || defaults[name] || '';
  const int = (name: string, fallback?: string): number => {
    const raw = get(name, fallback);
    const value = Number(raw);
    if (raw !== '' && (!Number.isInteger(value) || value < 0 || value > 65535)) {
      problems.push(`${name} must be a port number, got: ${raw}`);
    }
    return value;
  };
  const hours = (name: string, fallback?: string): number => {
    const raw = get(name, fallback);
    const value = Number(raw);
    if (raw !== '' && (!Number.isInteger(value) || value < 1 || value > 24 * 365)) {
      problems.push(`${name} must be a number of hours (1 or more), got: ${raw}`);
    }
    return value;
  };
  const range = (name: string, fallback: string | undefined, min: number, max: number, what: string): number => {
    const raw = get(name, fallback);
    const value = Number(raw);
    if (raw !== '' && (!Number.isInteger(value) || value < min || value > max)) {
      problems.push(`${name} must be ${what} (${min} to ${max}), got: ${raw}`);
    }
    return value;
  };
  const bool = (name: string, fallback?: string): boolean => {
    const raw = get(name, fallback).toLowerCase();
    if (raw !== '' && raw !== 'true' && raw !== 'false') {
      problems.push(`${name} must be true or false, got: ${raw}`);
    }
    return raw === 'true';
  };
  /** A feature switch: off when not written. */
  const flag = (name: string): boolean => (optional(name) === '' ? false : bool(name));

  const devMode = bool('UB_DEV_MODE', 'false');
  const corsOrigins = optional('cors-origins')
    .split(',')
    .map((o) => o.trim())
    .filter((o) => o !== '');
  for (const origin of corsOrigins) {
    if (!isOrigin(origin)) {
      problems.push(
        `cors-origins: "${origin}" is not an origin (scheme://host[:port], no path or trailing slash)`,
      );
    }
  }
  const environment = get('UB_ENV', 'local');
  // Not given (the backend's config.yaml): unknown, so neither the seeds folder nor the database is checked.
  const dbLocation = optional('db.location') === '' ? '' : resolve(get('db.location'));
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

  const storageType = get('storage.type');
  const local = storageType === 'local';
  if (storageType && storageType !== 'local' && storageType !== 's3') {
    problems.push(`storage.type must be local or s3, got: ${storageType}`);
  }
  const s3 = storageType === 's3';
  const allowedTypes = optional('storage.allowed-types')
    .split(',')
    .map((type) => type.trim().toLowerCase())
    .filter((type) => type !== '');
  for (const type of allowedTypes) {
    if (!MEDIA_RANGE.test(type)) {
      problems.push(`storage.allowed-types: "${type}" is not a content type (type/subtype or type/*)`);
    }
  }
  const bucket = s3 ? get('storage.s3.bucket') : optional('storage.s3.bucket');

  const appUrl = get('frontend.url');
  if (appUrl && !APP_URL.test(appUrl)) {
    problems.push(
      `frontend.url must be an http(s) URL without a trailing slash, e.g. https://app.example.com, got: ${appUrl}`,
    );
  }

  const backendUrl = get('backend.url');
  if (backendUrl && !APP_URL.test(backendUrl)) {
    problems.push(`backend.url must be an http(s) URL without a trailing slash, got: ${backendUrl}`);
  }

  // The frontend and the admin page on another origin than this API call it: their origins allowed, as a cors-origins
  // frontend's (cors-origins: other frontends only).
  const own = backendUrl && APP_URL.test(backendUrl) ? new URL(backendUrl).origin : '';
  const pageOrigins: string[] = [];
  const allow = (url: string) => {
    const origin = new URL(url).origin;
    if (origin !== own && !corsOrigins.includes(origin) && !pageOrigins.includes(origin)) pageOrigins.push(origin);
  };
  if (appUrl && APP_URL.test(appUrl)) allow(appUrl);
  const adminPage = optional('admin-frontend.url');
  if (adminPage && !/^https?:\/\/[^\s/?#]+(\/[^\s?#]*)?$/.test(adminPage)) {
    problems.push(`admin-frontend.url must be an http(s) URL, e.g. https://admin.example.com/admin/, got: ${adminPage}`);
  } else if (adminPage) {
    allow(adminPage);
  }

  // A provider is on when any of its settings is set; then all of them are required (docs/auth/social-login.md).
  const provider = <K extends string>(prefix: string, keys: readonly K[]): Record<K, string> | undefined => {
    // clientId: auth.providers.<provider>.client-id
    const names = keys.map((key) => `auth.providers.${prefix}.${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`);
    if (names.every((name) => optional(name) === '')) return undefined;
    return Object.fromEntries(keys.map((key, i) => [key, get(names[i]!)])) as Record<K, string>;
  };
  const oauth = ['clientId', 'clientSecret'] as const;
  const authMode = get('auth.mode');
  if (authMode && !(AUTH_MODES as readonly string[]).includes(authMode)) {
    problems.push(`auth.mode must be one of ${AUTH_MODES.join(', ')}, got: ${authMode}`);
  }
  const external = authMode === 'external';
  // Default mode's settings, required when the backend has the auth feature; else switches, off when not written.
  const accounts = !external && options.auth !== false;
  const authBool = (name: string) => (accounts ? bool(name) : flag(name));

  const providers: LoginProviders = {};
  const google = provider('google', oauth);
  if (google) providers.google = google;
  const microsoft = provider('microsoft', oauth);
  if (microsoft) providers.microsoft = { ...microsoft, tenant: get('auth.providers.microsoft.tenant') };
  const apple = provider('apple', ['clientId', 'teamId', 'keyId', 'privateKey'] as const);
  if (apple) providers.apple = { ...apple, privateKey: apple.privateKey.replaceAll('\\n', '\n') };
  const github = provider('github', oauth);
  if (github) providers.github = github;
  const facebook = provider('facebook', oauth);
  if (facebook) providers.facebook = facebook;
  const oidc = provider('oidc', ['issuer', 'clientId', 'clientSecret'] as const);
  if (oidc) {
    if (oidc.issuer && !APP_URL.test(oidc.issuer)) {
      problems.push(
        `auth.providers.oidc.issuer must be an http(s) URL without a trailing slash, got: ${oidc.issuer}`,
      );
    }
    providers.oidc = { ...oidc, name: get('auth.providers.oidc.name') };
  }
  const passwordLogin = authBool('auth.password-login');
  // Default mode's features: off in external mode, their settings not read (a warning lists them).
  const emailLogin = !external && flag('auth.email-login.enabled');
  const noLogin = !passwordLogin && optional('auth.password-login') !== '';
  if (accounts && noLogin && !emailLogin && Object.keys(providers).length === 0) {
    problems.push(
      `auth.password-login false needs another way to log in: a login provider (docs/auth/social-login.md) or ` +
        'auth.email-login.enabled (docs/auth/passwordless.md)',
    );
  }

  let passkeys: Passkeys | null = null;
  if (!external && flag('auth.passkeys.enabled') && APP_URL.test(appUrl)) {
    const appHost = new URL(appUrl).hostname;
    const rpId = get('auth.passkeys.rp-id').toLowerCase();
    // A passkey works on its domain and the subdomains: the RP ID is the app's host or a parent domain of it.
    const onDomain = (host: string) => host === rpId || host.endsWith(`.${rpId}`);
    if (rpId && !onDomain(appHost)) {
      problems.push(
        `auth.passkeys.rp-id must be the host of frontend.url or a parent domain of it, got: ${rpId}`,
      );
    }
    const origins = [
      appUrl,
      ...corsOrigins.filter((o) => o !== appUrl && isOrigin(o) && onDomain(new URL(o).hostname)),
    ];
    passkeys = { rpId, rpName: get('auth.passkeys.rp-name'), origins };
  }

  let twoFactor: TwoFactor | null = null;
  const requiredRoles = optional('auth.two-factor.required-roles')
    .split(',')
    .map((role) => role.trim())
    .filter((role) => role !== '');
  if (!external && flag('auth.two-factor.enabled')) {
    twoFactor = { issuer: get('auth.two-factor.issuer'), requiredRoles };
  } else if (requiredRoles.length > 0) {
    problems.push(`auth.two-factor.required-roles needs auth.two-factor.enabled`);
  }

  const authSecret = external || options.auth === false ? optional('auth.secret') : get('auth.secret');
  if (authSecret && authSecret.length < 32) {
    problems.push(`auth.secret must have at least 32 characters (e.g. openssl rand -base64 32)`);
  }

  let externalAuth: ExternalAuthSettings | null = null;
  const warnings: string[] = [];
  if (external) {
    const issuer = get('auth.external.issuer');
    if (issuer && !APP_URL.test(issuer)) {
      problems.push(
        `auth.external.issuer must be an http(s) URL without a trailing slash, got: ${issuer}`,
      );
    }
    externalAuth = {
      issuer,
      audience: get('auth.external.audience'),
      clientId: get('auth.external.client-id'),
      rolesClaim: optional('auth.external.roles-claim'),
      scope: get('auth.external.scope').trim().split(/\s+/).filter(Boolean).join(' '),
    };
    if (externalAuth.scope && !externalAuth.scope.split(' ').includes('openid')) {
      problems.push(`auth.external.scope must include openid, got: ${externalAuth.scope}`);
    }
    if (flag('auth.login-server')) {
      problems.push(`auth.login-server needs default mode: the login server has its own accounts`);
    }
    // Only what the environment sets: a project's local defaults may turn on default mode's features.
    const ignored = Object.keys(settings)
      .filter(
        (name) =>
          name.startsWith('auth.') &&
          settings[name] &&
          !EXTERNAL_SETTINGS.has(name) &&
          name !== 'auth.secret' &&
          name !== 'auth.login-server',
      )
      .sort();
    if (ignored.length > 0) {
      warnings.push(`external mode (docs/auth/external-auth.md) ignores ${ignored.join(', ')}`);
    }
  } else {
    for (const name of EXTERNAL_SETTINGS) {
      if (name !== 'auth.mode' && optional(name) !== '') problems.push(`${name} needs auth.mode: external`);
    }
  }

  const rateLimitOn = authBool('auth.rate-limit.enabled');
  if (accounts && !rateLimitOn && environment !== 'local') {
    warnings.push(`auth.rate-limit.enabled false: no limit per address on logins, signups and the login server (for tests only)`);
  }
  // Written when the limits are on (no value in the code); off and not written: 0, unused.
  const perMinute = (name: string) => {
    const key = `auth.rate-limit.${name}`;
    return rateLimitOn || optional(key) ? range(key, undefined, 1, 100_000, 'a number of requests a minute') : 0;
  };
  const rateLimit = {
    enabled: rateLimitOn,
    login: perMinute('login'),
    signup: perMinute('signup'),
    authorize: perMinute('authorize'),
    token: perMinute('token'),
    userinfo: perMinute('userinfo'),
  };
  const clientAddressHeader = optional('backend.client-address-header').toLowerCase();
  if (clientAddressHeader && !/^[a-z0-9!#$%&'*+.^_`|~-]+$/.test(clientAddressHeader)) {
    problems.push(`backend.client-address-header must be a header name, e.g. x-real-ip, got: ${optional('backend.client-address-header')}`);
  }

  const dbSsl = get('db.ssl');
  if (dbSsl && !(DB_SSL as readonly string[]).includes(dbSsl)) {
    problems.push(`db.ssl must be one of ${DB_SSL.join(', ')}, got: ${dbSsl}`);
  }

  // Without a server, emails only go to the log: none of the server's settings is used.
  const smtpHost = optional('email.smtp.host');
  const smtpSecurity = smtpHost ? get('email.smtp.security') : optional('email.smtp.security');
  if (smtpSecurity && !(SMTP_SECURITY as readonly string[]).includes(smtpSecurity)) {
    problems.push(
      `email.smtp.security must be one of ${SMTP_SECURITY.join(', ')}, got: ${smtpSecurity}`,
    );
  }
  // none: no TLS at all. Only for a server on this machine (Mailpit); elsewhere the login would cross the network
  // in clear text (a real server with its security forgotten).
  const LOOPBACK = ['localhost', '127.0.0.1', '::1', '[::1]'];
  if (smtpHost && smtpSecurity === 'none' && optional('email.smtp.username') && !LOOPBACK.includes(smtpHost)) {
    problems.push(`email.smtp.security none sends email.smtp.password unencrypted to ${smtpHost}: starttls or tls`);
  }
  const templates = readEmailTemplates(optional, problems);
  const emailFrom = smtpHost ? get('email.from') : optional('email.from');

  const config: UnobaseConfig = {
    devMode,
    environment,
    port: int('backend.port'),
    maxBodySizeKb: range('backend.max-body-size-kb', undefined, BODY_SIZE_KB.minimum, BODY_SIZE_KB.maximum, 'a number of KB'),
    appUrl,
    backendUrl,
    clientAddressHeader,
    db: {
      host: get('db.host'),
      port: int('db.port'),
      name: get('db.name'),
      user: get('db.app-user'),
      password: get('db.app-password'),
      location: dbLocation,
      poolMax: range('db.pool-size', undefined, 1, 1000, 'a number of connections'),
      ssl: dbSsl as DbSsl,
    },
    api: {
      // The backend's own spec, its main.ts gives it; none: the framework's endpoints only.
      spec: optional('openapi.file') ? resolve(optional('openapi.file')) : '',
    },
    auth: {
      mode: external ? 'external' : 'default',
      external: externalAuth,
      loginServer: !external && flag('auth.login-server'),
      rateLimit,
      secret: authSecret,
      cookieName: 'unobase_session',
      sessionDays: 30,
      cookieSecure: authBool('auth.cookie-secure'),
      requireVerifiedEmail: !external && flag('auth.require-verified-email'),
      passwordLogin: !external && passwordLogin,
      emailLogin: !external && emailLogin,
      emailLoginSignup: emailLogin && bool('auth.email-login.signup'),
      passkeys: external ? null : passkeys,
      twoFactor: external ? null : twoFactor,
      providers: external ? {} : providers,
    },
    warnings,
    cors: { origins: [...corsOrigins, ...pageOrigins] },
    adminFrontend: { url: adminPage, authClientId: optional('admin-frontend.auth-client-id') },
    realtime: {
      retentionHours: hours('realtime.retention-hours'),
    },
    jobs: {
      concurrency: range('jobs.concurrency', undefined, 0, 100, 'a number of jobs'),
      retentionDays: range('jobs.retention-days', undefined, 1, 3650, 'a number of days'),
    },
    email: {
      from: emailFrom,
      ...(Object.keys(templates).length > 0 && { templates }),
      smtp: {
        host: smtpHost,
        port: smtpHost ? int('email.smtp.port') : 0, // no server: not used
        username: optional('email.smtp.username'),
        password: optional('email.smtp.password'),
        security: smtpSecurity as SmtpSecurity,
      },
    },
    storage: {
      type: storageType === 's3' ? 's3' : 'local',
      maxFileSizeMb: range('storage.max-file-size-mb', undefined, 1, 1024, 'a number of MB'),
      allowedTypes,
      local: { path: local ? resolve(get('storage.local.path')) : '' },
      s3: {
        endpoint: optional('storage.s3.endpoint'),
        region: s3 ? get('storage.s3.region') : optional('storage.s3.region'),
        bucket,
        publicBucket: s3 ? get('storage.s3.public-bucket') : optional('storage.s3.public-bucket'),
        accessKey: s3 ? get('storage.s3.access-key') : optional('storage.s3.access-key'),
        secretKey: s3 ? get('storage.s3.secret-key') : optional('storage.s3.secret-key'),
        pathStyle: s3 ? bool('storage.s3.path-style') : flag('storage.s3.path-style'),
        createBucket: flag('storage.s3.create-bucket'),
      },
    },
  };

  if (problems.length > 0) {
    throw new ConfigError(problems);
  }
  return config;
}
