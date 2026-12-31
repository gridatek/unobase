/**
 * What a test backend runs with: every setting a backend requires, as variables. The code has no values of its own
 * (docs/get-started/configuration.md), so each test starts from these and changes what it checks.
 */
export const TEST_SETTINGS: Readonly<Record<string, string>> = {
  'apps.web.type': 'frontend',
  // Said here: a test that adds a frontend has several.
  'apps.web.main': 'true',
  'apps.web.url': 'https://app.example.com',
  'apps.api.type': 'backend',
  'apps.api.url': 'https://app.example.com',
  'apps.api.port': '3000',
  'apps.api.max-body-size-kb': '1024',
  'apps.api.function-timeout-seconds': '30',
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
  'jobs.retention-days': '7',
};

/** Another frontend of the test's project, next to `web`: its dashboard, for one. */
export const frontendSettings = (name: string, url: string, clientId = ''): Record<string, string> => ({
  [`apps.${name}.type`]: 'frontend',
  [`apps.${name}.url`]: url,
  ...(clientId && { [`apps.${name}.auth-client-id`]: clientId }),
});
