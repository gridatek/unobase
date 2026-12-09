import { defineConfig, devices } from '@playwright/test';

/**
 * The company's apps together (docs/contributing/limits.md): `accounts`, the login server; `shop` and `helpdesk`, apps in external
 * mode that log in there; `partner`, an app of another company, allowed on the consent page. Black-box, through the
 * browsers, against the four stacks running:
 *
 *   npx unobase -C projects/accounts dev, and npx nx serve accounts-frontend
 *   npx unobase -C projects/shop dev, and npx nx serve shop-frontend
 *   npx unobase -C projects/helpdesk dev, and npx nx serve helpdesk-frontend
 *   npx unobase -C projects/partner dev, and npx nx serve partner-frontend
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
