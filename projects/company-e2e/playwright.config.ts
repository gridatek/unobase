import { defineConfig, devices } from '@playwright/test';

/**
 * The company's apps together (docs/contributing/limits.md): `accounts`, the login server; `shop` and `helpdesk`, apps in external
 * mode that log in there; `partner`, an app of another company, allowed on the consent page. Black-box, through the
 * browsers, against the five stacks running:
 *
 *   npx nx dev accounts-backend, and npx nx serve accounts-frontend
 *   npx nx dev shop-backend, and npx nx serve shop-frontend
 *   npx nx dev helpdesk-backend, and npx nx serve helpdesk-frontend
 *   npx nx dev partner-backend, and npx nx serve partner-frontend
 *   npx nx serve dashboard-frontend --configuration=shop, and --configuration=helpdesk: their dashboards
 *   npx nx dev meta-dashboard-backend, and npx nx serve meta-dashboard-frontend: the page that lists them
 *
 * Each test creates its own users and data, so tests can run in parallel against the same databases.
 */
export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  retries: 0,
  outputDir: '../../test-results',
  reporter: process.env['CI']
    ? [['github'], ['html', { open: 'never', outputFolder: '../../playwright-report' }]]
    : 'list',
  use: {
    ...devices['Desktop Chrome'],
    trace: 'retain-on-failure',
  },
});
