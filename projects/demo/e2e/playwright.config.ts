import { defineConfig, devices } from '@playwright/test';

/**
 * Black-box tests against a running stack (frontend + backend + PostgreSQL), e.g. started with
 * `docker compose --profile full up` in projects/demo.
 *
 * - api: HTTP tests of the backend contract. They do not depend on Java: every backend implementation
 *   must pass them (see docs/architecture.md, "Multi-language backends").
 * - client: the TypeScript client (framework/client) in Node, token mode, against the same backend.
 * - ui: real browser tests through the Angular app (which uses the client in cookie mode).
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
  projects: [
    { name: 'api', testDir: './tests/api' },
    { name: 'client', testDir: './tests/client' },
    { name: 'ui', testDir: './tests/ui', use: { ...devices['Desktop Chrome'] } },
    // Both backends on one database: CI only, one phase per backend switch (tests/switch).
    ...(process.env['E2E_SWITCH_PHASE'] ? [{ name: 'switch', testDir: './tests/switch' }] : []),
  ],
});
