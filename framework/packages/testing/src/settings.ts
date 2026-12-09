/**
 * What a test backend runs with: every setting a backend requires, as variables. The code has no values of its own
 * (docs/get-started/configuration.md), so each test starts from these and changes what it checks.
 */
export const TEST_SETTINGS: Readonly<Record<string, string>> = {
  UB_FRONTEND_URL: 'https://app.example.com',
  UB_BACKEND_URL: 'https://app.example.com',
  UB_SERVER_PORT: '8080',
  UB_DB_HOST: 'localhost',
  UB_DB_PORT: '5432',
  UB_DB_NAME: 'demo',
  UB_DB_APP_USER: 'demo_app',
  UB_DB_APP_PASSWORD: 'secret',
  UB_DB_SSL: 'disable',
  UB_DB_POOL_SIZE: '10',
  UB_AUTH_MODE: 'default',
  UB_AUTH_SECRET: 'a-test-secret-of-at-least-32-characters',
  UB_AUTH_COOKIE_SECURE: 'true',
  UB_AUTH_RATE_LIMIT: 'true',
  UB_AUTH_PASSWORD_LOGIN: 'true',
  UB_STORAGE_TYPE: 'local',
  UB_STORAGE_MAX_FILE_SIZE_MB: '10',
  UB_STORAGE_LOCAL_PATH: 'data/storage',
  UB_REALTIME_RETENTION_HOURS: '24',
  UB_JOBS_CONCURRENCY: '2',
  UB_JOBS_RETENTION_DAYS: '7',
};
