import { resolve } from 'node:path';

import { isOrigin } from './cors.ts';

/**
 * Unobase settings, read from environment variables (docs/configuration.md).
 */
/** The deployments, matching the `db/seeds/<environment>` folders. */
export const ENVIRONMENTS = ['local', 'staging', 'production'] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

export interface UnobaseConfig {
  /**
   * `UB_DEV_MODE`: `true` for local development (the Nx serve targets); `false` (default) for everything else,
   * including Docker images in the local environment (docs/configuration.md#dev-mode-and-environment).
   */
  devMode: boolean;
  /** `UB_ENV`: which deployment (local, staging or production); selects `db/seeds/<environment>`. */
  environment: Environment;
  /** `UB_BACKEND_PORT`: HTTP port. */
  port: number;
  /**
   * `UB_APP_URL`: the frontend's URL, e.g. `https://app.example.com`, for the links in emails (`/verify-email`,
   * `/reset-password`, docs/authentication.md). Required.
   */
  appUrl: string;
  db: {
    host: string;
    port: number;
    name: string;
    /** The application account (never the owner account). */
    user: string;
    password: string;
    /** Absolute path of the project's `db/` folder (`UB_DB_LOCATION`). */
    location: string;
    /** Connections in the pool. */
    poolMax: number;
  };
  api: {
    /**
     * Absolute path of the project's `api/` folder (`UB_API_LOCATION`), with its own OpenAPI file for its custom
     * endpoints (docs/openapi.md). Optional: the folder or the file may not exist.
     */
    location: string;
  };
  auth: {
    /**
     * `UB_AUTH_SECRET`: Better Auth's secret: signs its cookies and tokens (docs/better-auth.md). Required, at least 32
     * characters. Changing it logs everyone out.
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
  };
  cors: {
    /**
     * `UB_CORS_ORIGINS`: frontends on another origin allowed to call the API with the session cookie, comma-separated
     * (docs/deployment.md). Default: none, the frontend is on the same origin.
     */
    origins: string[];
  };
  realtime: {
    /** `UB_REALTIME_RETENTION_HOURS`: how long events are kept for clients to resume (docs/realtime.md). Default 24. */
    retentionHours: number;
  };
  jobs: {
    /** `UB_JOBS_CONCURRENCY`: jobs this instance runs at the same time; 0: none, and no schedules (docs/jobs.md). Default 2. */
    concurrency: number;
    /** `UB_JOBS_RETENTION_DAYS`: done and failed jobs are deleted after this many days (docs/jobs.md). Default 7. */
    retentionDays: number;
  };
  email: {
    /** `UB_EMAIL_FROM`: the sender, e.g. `My App <no-reply@example.com>`. Required with an SMTP server. */
    from: string;
    /** `UB_SMTP_*` (docs/email.md). No host: emails are written to the log instead of being sent. */
    smtp: {
      host: string;
      /** `UB_SMTP_PORT`. Default 587. */
      port: number;
      username: string;
      password: string;
      /** `UB_SMTP_SECURITY`: `starttls` (default, port 587), `tls` (port 465) or `none` (e.g. Mailpit). */
      security: SmtpSecurity;
    };
  };
  storage: {
    type: 'local' | 's3';
    /** `UB_STORAGE_MAX_FILE_SIZE_MB`: the largest file accepted, from 1 to 1024 MB (docs/storage.md). Default 10. */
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
      /** `UB_S3_PUBLIC_BUCKET`: public files, read by browsers straight from the storage. Default `<bucket>-public`. */
      publicBucket: string;
      accessKey: string;
      secretKey: string;
      pathStyle: boolean;
      createBucket: boolean;
    };
  };
}

export const SMTP_SECURITY = ['starttls', 'tls', 'none'] as const;
export type SmtpSecurity = (typeof SMTP_SECURITY)[number];

export type Env = Readonly<Record<string, string | undefined>>;

/** Thrown when variables are missing or invalid; lists every problem at once. */
export class ConfigError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`Unobase: invalid configuration:\n  - ${problems.join('\n  - ')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

/** An http(s) URL without a trailing slash, query or fragment, as in UB_APP_URL. */
const APP_URL = /^https?:\/\/[^\s/?#]+(\/[^\s?#]*[^\s?#/])?$/;

/** `type/subtype` or `type/*`, as in UB_STORAGE_ALLOWED_TYPES. */
const MEDIA_RANGE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/(\*|[a-z0-9][a-z0-9!#$&^_.+-]*)$/;

/**
 * Reads the configuration.
 *
 * @param env the environment, usually `process.env`. An empty value counts as unset.
 * @param defaults values used when a variable is unset: the project's local defaults.
 */
export function loadConfig(env: Env = process.env, defaults: Env = {}): UnobaseConfig {
  const problems: string[] = [];

  const get = (name: string, fallback?: string): string => {
    const value = env[name] || defaults[name] || fallback;
    if (value === undefined || value === '') {
      problems.push(`${name} is required`);
      return '';
    }
    return value;
  };
  const optional = (name: string): string => env[name] || defaults[name] || '';
  const int = (name: string, fallback: string): number => {
    const raw = get(name, fallback);
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 0 || value > 65535) {
      problems.push(`${name} must be a port number, got: ${raw}`);
    }
    return value;
  };
  const hours = (name: string, fallback: string): number => {
    const raw = get(name, fallback);
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 1 || value > 24 * 365) {
      problems.push(`${name} must be a number of hours (1 or more), got: ${raw}`);
    }
    return value;
  };
  const range = (name: string, fallback: string, min: number, max: number, what: string): number => {
    const raw = get(name, fallback);
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min || value > max) {
      problems.push(`${name} must be ${what} (${min} to ${max}), got: ${raw}`);
    }
    return value;
  };
  const bool = (name: string, fallback: string): boolean => {
    const raw = get(name, fallback).toLowerCase();
    if (raw !== 'true' && raw !== 'false') {
      problems.push(`${name} must be true or false, got: ${raw}`);
    }
    return raw === 'true';
  };

  const devMode = bool('UB_DEV_MODE', 'false');
  const corsOrigins = optional('UB_CORS_ORIGINS')
    .split(',')
    .map((o) => o.trim())
    .filter((o) => o !== '');
  for (const origin of corsOrigins) {
    if (!isOrigin(origin)) {
      problems.push(`UB_CORS_ORIGINS: "${origin}" is not an origin (scheme://host[:port], no path or trailing slash)`);
    }
  }
  const environment = get('UB_ENV', 'local');
  if (!(ENVIRONMENTS as readonly string[]).includes(environment)) {
    problems.push(`UB_ENV must be one of ${ENVIRONMENTS.join(', ')}, got: ${environment}`);
  }

  const storageType = get('UB_STORAGE_TYPE', 'local');
  if (storageType !== 'local' && storageType !== 's3') {
    problems.push(`UB_STORAGE_TYPE must be 'local' or 's3', got: ${storageType}`);
  }
  const s3 = storageType === 's3';
  const allowedTypes = optional('UB_STORAGE_ALLOWED_TYPES')
    .split(',')
    .map((type) => type.trim().toLowerCase())
    .filter((type) => type !== '');
  for (const type of allowedTypes) {
    if (!MEDIA_RANGE.test(type)) {
      problems.push(`UB_STORAGE_ALLOWED_TYPES: "${type}" is not a content type (type/subtype or type/*)`);
    }
  }
  const bucket = s3 ? get('UB_S3_BUCKET') : optional('UB_S3_BUCKET');

  const appUrl = get('UB_APP_URL');
  if (appUrl && !APP_URL.test(appUrl)) {
    problems.push(
      `UB_APP_URL must be an http(s) URL without a trailing slash, e.g. https://app.example.com, got: ${appUrl}`,
    );
  }

  const authSecret = get('UB_AUTH_SECRET');
  if (authSecret && authSecret.length < 32) {
    problems.push('UB_AUTH_SECRET must have at least 32 characters (e.g. openssl rand -base64 32)');
  }

  const smtpHost = optional('UB_SMTP_HOST');
  const smtpSecurity = get('UB_SMTP_SECURITY', 'starttls');
  if (!(SMTP_SECURITY as readonly string[]).includes(smtpSecurity)) {
    problems.push(`UB_SMTP_SECURITY must be one of ${SMTP_SECURITY.join(', ')}, got: ${smtpSecurity}`);
  }
  // Without a server, emails only go to the log: any sender will do.
  const emailFrom = smtpHost ? get('UB_EMAIL_FROM') : optional('UB_EMAIL_FROM') || 'Unobase <no-reply@localhost>';

  const config: UnobaseConfig = {
    devMode,
    environment: environment as Environment,
    port: int('UB_BACKEND_PORT', '8080'),
    appUrl,
    db: {
      host: get('UB_DB_HOST', 'localhost'),
      port: int('UB_DB_PORT', '5432'),
      name: get('UB_DB_NAME'),
      user: get('UB_DB_APP_USER'),
      password: get('UB_DB_APP_PASSWORD'),
      location: resolve(get('UB_DB_LOCATION', 'db')),
      poolMax: 10,
    },
    api: {
      location: resolve(optional('UB_API_LOCATION') || 'api'),
    },
    auth: {
      secret: authSecret,
      cookieName: 'unobase_session',
      sessionDays: 30,
      cookieSecure: bool('UB_AUTH_COOKIE_SECURE', devMode ? 'false' : 'true'),
      requireVerifiedEmail: bool('UB_AUTH_REQUIRE_VERIFIED_EMAIL', 'false'),
    },
    cors: { origins: corsOrigins },
    realtime: {
      retentionHours: hours('UB_REALTIME_RETENTION_HOURS', '24'),
    },
    jobs: {
      concurrency: range('UB_JOBS_CONCURRENCY', '2', 0, 100, 'a number of jobs'),
      retentionDays: range('UB_JOBS_RETENTION_DAYS', '7', 1, 3650, 'a number of days'),
    },
    email: {
      from: emailFrom,
      smtp: {
        host: smtpHost,
        port: int('UB_SMTP_PORT', '587'),
        username: optional('UB_SMTP_USERNAME'),
        password: optional('UB_SMTP_PASSWORD'),
        security: smtpSecurity as SmtpSecurity,
      },
    },
    storage: {
      type: storageType === 's3' ? 's3' : 'local',
      maxFileSizeMb: range('UB_STORAGE_MAX_FILE_SIZE_MB', '10', 1, 1024, 'a number of MB'),
      allowedTypes,
      local: { path: resolve(get('UB_STORAGE_LOCAL_PATH', 'data/storage')) },
      s3: {
        endpoint: optional('UB_S3_ENDPOINT'),
        region: optional('UB_S3_REGION') || 'auto',
        bucket,
        publicBucket: optional('UB_S3_PUBLIC_BUCKET') || (bucket ? `${bucket}-public` : ''),
        accessKey: s3 ? get('UB_S3_ACCESS_KEY') : optional('UB_S3_ACCESS_KEY'),
        secretKey: s3 ? get('UB_S3_SECRET_KEY') : optional('UB_S3_SECRET_KEY'),
        pathStyle: true,
        createBucket: bool('UB_S3_CREATE_BUCKET', 'false'),
      },
    },
  };

  if (problems.length > 0) {
    throw new ConfigError(problems);
  }
  return config;
}
