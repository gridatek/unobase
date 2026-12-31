/**
 * What a test backend runs with: every setting a backend requires, as variables. The code has no values of its own
 * (docs/get-started/configuration.md), so each test starts from these and changes what it checks.
 */
export const TEST_SETTINGS: Readonly<Record<string, string>> = {
  'frontend.url': 'https://app.example.com',
  'backend.url': 'https://app.example.com',
  'backend.port': '3000',
  'backend.max-body-size-kb': '1024',
  'backend.function-timeout-seconds': '30',
  'db.host': 'localhost',
  'db.port': '5432',
  'db.name': 'demo',
  'db.app-user': 'demo_app',
  'db.app-password': 'secret',
  'db.ssl': 'disable',
  'db.pool-size': '10',
  'auth.mode': 'default',
  'auth.secret': 'a-test-secret-of-at-least-32-characters',
  'auth.cookie-secure': 'true',
  // Off: every test's requests come from one address (the rate limit tests turn them on).
  'auth.rate-limit.enabled': 'false',
  'auth.password-login': 'true',
  'storage.type': 'local',
  'storage.max-file-size-mb': '10',
  'storage.local.path': 'data/storage',
  'realtime.retention-hours': '24',
  'jobs.concurrency': '2',
  'jobs.timeout-seconds': '900',
  'jobs.retention-days': '7',
};
