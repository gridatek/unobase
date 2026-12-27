import { defineConfig, devices } from '@playwright/test';

/**
 * Browser tests of the game, running: npx nx dev game-backend and npx nx serve game-frontend (CI: .github/workflows/ci.yml).
 * Each test has a game of its own.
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
  use: { baseURL: process.env['E2E_BASE_URL'] ?? 'http://localhost:10800', trace: 'retain-on-failure' },
  projects: [{ name: 'ui', use: { ...devices['Desktop Chrome'] } }],
});
