import { defineConfig, devices } from '@playwright/test';

/**
 * Black-box tests against a running demo (frontend + backend + PostgreSQL), e.g. npx nx dev demo-backend and
 * npx nx serve demo-frontend (CI: .github/workflows/ci.yml).
 *
 * - api: HTTP tests of the backend contract.
 * - client: the TypeScript client (framework/packages/client) in Node, token mode, against the same backend.
 * - ui: real browser tests through the Angular app (which uses the client in cookie mode).
 * - ui-webkit: the same in WebKit, Safari's engine (every browser on iOS): Temporal and the polyfill
 *   (docs/database/types.md). Not passkeys.spec.ts: its virtual authenticator is Chromium's (CDP).
 * - external: with E2E_AUTH_MODE=external, instead of the others: the stack in external mode (docs/auth/external-auth.md),
 *   Keycloak as its login server, and a second app (E2E_SECOND_APP_URL).
 *
 * The company's apps together (accounts as the login server of the shop) have their own tests: projects/company-e2e.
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
    process.env['E2E_AUTH_MODE'] === 'external'
      ? [
          {
            name: 'external',
            testDir: './tests/external',
            use: { ...devices['Desktop Chrome'] },
          },
        ]
      : [
          { name: 'api', testDir: './tests/api' },
          { name: 'client', testDir: './tests/client' },
          { name: 'ui', testDir: './tests/ui', use: { ...devices['Desktop Chrome'] } },
          {
            name: 'ui-webkit',
            testDir: './tests/ui',
            testIgnore: ['passkeys.spec.ts'],
            use: { ...devices['Desktop Safari'] },
          },
        ],
});
