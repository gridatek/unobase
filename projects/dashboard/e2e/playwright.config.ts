import { defineConfig, devices } from '@playwright/test';

import { BASE_URL } from './tests/pages';

/**
 * Browser tests of the dashboard, running: npx nx dev dashboard-backend and npx nx serve dashboard-frontend (CI:
 * .github/workflows/ci.yml): its environments, its pages, the login and the admin's own account.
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
  use: { baseURL: BASE_URL, trace: 'retain-on-failure' },
  projects: [{ name: 'ui', use: { ...devices['Desktop Chrome'] } }],
});
