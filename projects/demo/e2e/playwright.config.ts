import { defineConfig, devices } from '@playwright/test';

/**
 * Black-box tests against a running stack (frontend + backend + PostgreSQL), e.g. started with
 * `docker compose --profile full up` in projects/demo.
 *
 * - api: HTTP tests of the backend contract.
 * - client: the TypeScript client (framework/client) in Node, token mode, against the same backend.
 * - ui: real browser tests through the Angular app (which uses the client in cookie mode).
 * - external: with E2E_AUTH_MODE=external, instead of the others: the stack in external mode (docs/external-auth.md),
 *   Keycloak as its login server, and a second app (E2E_SECOND_APP_URL).
 * - login-server: with E2E_AUTH_MODE=login-server, instead of the others: the demo as the login server of a second app
 *   with its own backend in external mode (docs/login-server.md, E2E_SECOND_APP_URL).
 *
 * Each test creates its own users and data, and reads only that data, so tests can run in parallel
 * against the same database without resetting it.
 */
export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  retries: 0,
  // Paths are relative to this file: reports go to the workspace root (gitignored).
  outputDir: '../../../test-results',
  reporter: process.env['CI']
    ? [['github'], ['html', { open: 'never', outputFolder: '../../../playwright-report' }]]
    : 'list',
  use: {
    baseURL: process.env['E2E_BASE_URL'] ?? 'http://localhost:10100',
    trace: 'retain-on-failure',
  },
  projects:
    process.env['E2E_AUTH_MODE'] === 'external' || process.env['E2E_AUTH_MODE'] === 'login-server'
      ? [
          {
            name: process.env['E2E_AUTH_MODE'],
            testDir: `./tests/${process.env['E2E_AUTH_MODE']}`,
            use: { ...devices['Desktop Chrome'] },
          },
        ]
      : [
          { name: 'api', testDir: './tests/api' },
          { name: 'client', testDir: './tests/client' },
          { name: 'ui', testDir: './tests/ui', use: { ...devices['Desktop Chrome'] } },
        ],
});
