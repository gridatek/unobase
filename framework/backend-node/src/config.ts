import { resolve } from 'node:path';

/**
 * Unobase settings, read from environment variables. The names are the same as for the Java backend
 * (docs/configuration.md), so one `.env` file works with either backend.
 */
/** How the code runs (docs/configuration.md#mode-and-environment). */
export type Mode = 'dev' | 'prod';
/** The deployments, matching the `db/seeds/<environment>` folders. */
export const ENVIRONMENTS = ['local', 'staging', 'production'] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

export interface UnobaseConfig {
  /**
   * `UNOBASE_MODE`: `dev` for local development (the Nx serve targets), `prod` for everything else, including
   * Docker images in the local environment. Default `prod`.
   */
  mode: Mode;
  /** `UNOBASE_ENV`: which deployment (local, staging or production); selects `db/seeds/<environment>`. */
  environment: Environment;
  /** `BACKEND_PORT`: HTTP port. */
  port: number;
  db: {
    host: string;
    port: number;
    name: string;
    /** The application account (never the owner account). */
    user: string;
    password: string;
    /** Absolute path of the project's `db/` folder (`UNOBASE_DB_LOCATION`). */
    location: string;
    /** Connections in the pool. */
    poolMax: number;
  };
  api: {
    /**
     * Absolute path of the project's `api/` folder (`UNOBASE_API_LOCATION`), with its own OpenAPI file for its custom
     * endpoints (docs/openapi.md). Optional: the folder or the file may not exist.
     */
    location: string;
  };
  auth: {
    cookieName: string;
    sessionDays: number;
    /** `AUTH_COOKIE_SECURE`: HTTPS-only session cookie. Default: true in prod mode, false in dev mode. */
    cookieSecure: boolean;
  };
  realtime: {
    /** `REALTIME_RETENTION_HOURS`: how long events are kept for clients to resume (docs/realtime.md). Default 24. */
    retentionHours: number;
  };
  storage: {
    type: 'local' | 's3';
    local: { path: string };
    s3: {
      /** Empty means AWS S3. */
      endpoint: string;
      region: string;
      bucket: string;
      accessKey: string;
      secretKey: string;
      pathStyle: boolean;
      createBucket: boolean;
    };
  };
}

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

/**
 * Reads the configuration.
 *
 * @param env the environment, usually `process.env`. An empty value counts as unset.
 * @param defaults values used when a variable is unset: the project's local defaults, like the
 *   `${VAR:default}` values of the Java backend's application.yml.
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
  const bool = (name: string, fallback: string): boolean => {
    const raw = get(name, fallback).toLowerCase();
    if (raw !== 'true' && raw !== 'false') {
      problems.push(`${name} must be true or false, got: ${raw}`);
    }
    return raw === 'true';
  };

  const mode = get('UNOBASE_MODE', 'prod').toLowerCase();
  if (mode !== 'dev' && mode !== 'prod') {
    problems.push(`UNOBASE_MODE must be 'dev' or 'prod', got: ${mode}`);
  }
  const environment = get('UNOBASE_ENV', 'local');
  if (!(ENVIRONMENTS as readonly string[]).includes(environment)) {
    problems.push(`UNOBASE_ENV must be one of ${ENVIRONMENTS.join(', ')}, got: ${environment}`);
  }

  const storageType = get('STORAGE_TYPE', 'local');
  if (storageType !== 'local' && storageType !== 's3') {
    problems.push(`STORAGE_TYPE must be 'local' or 's3', got: ${storageType}`);
  }
  const s3 = storageType === 's3';

  const config: UnobaseConfig = {
    mode: mode === 'dev' ? 'dev' : 'prod',
    environment: environment as Environment,
    port: int('BACKEND_PORT', '8080'),
    db: {
      host: get('DB_HOST', 'localhost'),
      port: int('DB_PORT', '5432'),
      name: get('DB_NAME'),
      user: get('DB_APP_USER'),
      password: get('DB_APP_PASSWORD'),
      location: resolve(get('UNOBASE_DB_LOCATION', 'db')),
      poolMax: 10,
    },
    api: {
      location: resolve(optional('UNOBASE_API_LOCATION') || 'api'),
    },
    auth: {
      cookieName: 'unobase_session',
      sessionDays: 30,
      cookieSecure: bool('AUTH_COOKIE_SECURE', mode === 'dev' ? 'false' : 'true'),
    },
    realtime: {
      retentionHours: hours('REALTIME_RETENTION_HOURS', '24'),
    },
    storage: {
      type: storageType === 's3' ? 's3' : 'local',
      local: { path: resolve(get('STORAGE_LOCAL_PATH', 'data/storage')) },
      s3: {
        endpoint: optional('S3_ENDPOINT'),
        region: optional('S3_REGION') || 'auto',
        bucket: s3 ? get('S3_BUCKET') : optional('S3_BUCKET'),
        accessKey: s3 ? get('S3_ACCESS_KEY') : optional('S3_ACCESS_KEY'),
        secretKey: s3 ? get('S3_SECRET_KEY') : optional('S3_SECRET_KEY'),
        pathStyle: true,
        createBucket: bool('S3_CREATE_BUCKET', 'false'),
      },
    },
  };

  if (problems.length > 0) {
    throw new ConfigError(problems);
  }
  return config;
}
