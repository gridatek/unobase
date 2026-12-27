import { defineConfig, devices } from '@playwright/test';

/**
 * Browser tests of the blog, running: npx nx dev blog-react (CI: .github/workflows/ci.yml).
 * They read the posts of unobase/db/seeds/local, and Ada writes one more at each run.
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
  use: { baseURL: process.env['E2E_BASE_URL'] ?? 'http://localhost:11000', trace: 'retain-on-failure' },
  projects: [{ name: 'ui', use: { ...devices['Desktop Chrome'] } }],
});
