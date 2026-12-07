import { defineConfig, devices } from '@playwright/test';

/**
 * The company's apps together (docs/limits.md): `accounts`, the login server, and `shop`, an app in external mode
 * that logs in there. Black-box, through the browsers, against both stacks running:
 *
 *   cd projects/accounts && docker compose --profile full up -d --build --wait
 *   cd projects/shop && docker compose --profile full up -d --build --wait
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
