import { defineConfig, devices } from '@playwright/test';

/**
 * Browser tests of the React demo, running: npx nx dev react-backend and npx nx serve react-frontend (CI:
 * .github/workflows/ci.yml). Better Auth's own client and Better Auth UI's screens, as they come, on an Unobase backend.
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
  use: { baseURL: process.env['E2E_BASE_URL'] ?? 'http://localhost:10600', trace: 'retain-on-failure' },
  projects: [{ name: 'ui', use: { ...devices['Desktop Chrome'] } }],
});
