import { defineConfig, devices } from '@playwright/test';

/**
 * Browser tests of the Angular demo, running: npx nx dev dashboard-backend and npx nx serve dashboard-frontend (CI:
 * .github/workflows/ci.yml): its accounts, notes and files, and its admin pages.
 */
export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  retries: 0,
  outputDir: '../../../test-results',
  reporter: process.env['CI']
    ? [['github'], ['html', { open: 'never', outputFolder: '../../../playwright-report' }]]
    : 'list',
  use: { baseURL: process.env['E2E_BASE_URL'] ?? 'http://localhost:10700', trace: 'retain-on-failure' },
  projects: [{ name: 'ui', use: { ...devices['Desktop Chrome'] } }],
});
