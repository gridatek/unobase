import { defineConfig, devices } from '@playwright/test';

/**
 * The website as it is deployed (npx nx e2e website-e2e): built, prepared for Cloudflare Pages (website/tools/pages.ts)
 * and served the way Pages serves it (serve.ts), on a desktop, phones and a tablet. Chromium only, as in CI.
 *
 * With E2E_BASE_URL (https://unobase.dev), the same tests against that site instead.
 */
const port = 4310;
const baseURL = process.env['E2E_BASE_URL'] ?? `http://localhost:${port}`;
const phone = ['phone-320', 'phone', 'tablet'];

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  retries: 0,
  outputDir: '../../test-results/website',
  reporter: process.env['CI']
    ? [['github'], ['html', { open: 'never', outputFolder: '../../playwright-report/website' }]]
    : 'list',
  use: { baseURL, trace: 'retain-on-failure' },
  webServer: process.env['E2E_BASE_URL']
    ? undefined
    : {
        command: `node website/e2e/serve.ts dist/website/browser ${port}`,
        cwd: '../..',
        url: `${baseURL}/`,
        reuseExistingServer: !process.env['CI'],
      },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] }, testIgnore: /mobile\.spec/ },
    // The smallest phones in use (iPhone SE, small Androids): where a layout breaks first.
    {
      name: phone[0],
      use: { ...devices['Pixel 7'], viewport: { width: 320, height: 640 } },
      testMatch: /mobile\.spec/,
    },
    { name: phone[1], use: { ...devices['Pixel 7'] }, testMatch: /mobile\.spec/ },
    { name: phone[2], use: { ...devices['Galaxy Tab S4'] }, testMatch: /mobile\.spec/ },
  ],
});
