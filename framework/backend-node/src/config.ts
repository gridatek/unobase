import { resolve } from 'node:path';

/**
 * Monobase settings, read from environment variables. The names are the same as for the Java backend
 * (docs/configuration.md), so one `.env` file works with either backend.
 */
export interface MonobaseConfig {
  /** `MONOBASE_ENV`: selects the `db/seeds/<environment>` folder. */
  environment: string;
  /** `BACKEND_PORT`: HTTP port. */
  port: number;
  db: {
    host: string;
    port: number;
    name: string;
    /** The application account (never the owner account). */
    user: string;
    password: string;
    /** Absolute path of the project's `db/` folder (`MONOBASE_DB_LOCATION`). */
    location: string;
    /** Connections in the pool. */
    poolMax: number;
  };
  auth: {
    cookieName: string;
    sessionDays: number;
    cookieSecure: boolean;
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
    super(`Monobase: invalid configuration:\n  - ${problems.join('\n  - ')}`);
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
export function loadConfig(env: Env = process.env, defaults: Env = {}): MonobaseConfig {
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
  const bool = (name: string, fallback: string): boolean => {
    const raw = get(name, fallback).toLowerCase();
    if (raw !== 'true' && raw !== 'false') {
      problems.push(`${name} must be true or false, got: ${raw}`);
    }
    return raw === 'true';
  };

  const storageType = get('STORAGE_TYPE', 'local');
  if (storageType !== 'local' && storageType !== 's3') {
    problems.push(`STORAGE_TYPE must be 'local' or 's3', got: ${storageType}`);
  }
  const s3 = storageType === 's3';

  const config: MonobaseConfig = {
    environment: get('MONOBASE_ENV', 'local'),
    port: int('BACKEND_PORT', '8080'),
    db: {
      host: get('DB_HOST', 'localhost'),
      port: int('DB_PORT', '5432'),
      name: get('DB_NAME'),
      user: get('DB_APP_USER'),
      password: get('DB_APP_PASSWORD'),
      location: resolve(get('MONOBASE_DB_LOCATION', 'db')),
      poolMax: 10,
    },
    auth: {
      cookieName: 'monobase_session',
      sessionDays: 30,
      cookieSecure: bool('AUTH_COOKIE_SECURE', 'false'),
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
