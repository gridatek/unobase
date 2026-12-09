import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { test as base, expect, type Page } from '@playwright/test';

/** Every page of the site, as paths: the sitemap's (the build checks it lists exactly the site's pages). */
export const PAGES = [
  ...readFileSync(join(process.cwd(), 'website', 'public', 'sitemap.xml'), 'utf8').matchAll(/<loc>([^<]+)<\/loc>/g),
].map((match) => new URL(match[1]).pathname);

/** The page's errors (uncaught, and console errors such as hydration's), to be none at the end of a test. */
export function errorsOf(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    // The 404 page's own status, which the browser reports as a failed load.
    if (message.type() === 'error' && !message.text().includes('status of 404')) errors.push(message.text());
  });
  return errors;
}

/**
 * Playwright's test, failing a test when its page had an error (uncaught, or logged: a hydration mismatch is), on
 * any page it went to. Its `page.goto` returns once the app has taken the prerendered page over (hydration: no
 * `ngh` attribute left), as a visitor who waits a moment: before, a link reloads the page and a button may not answer.
 */
export const test = base.extend<{ errors: string[] }>({
  page: async ({ page }, use) => {
    const goto = page.goto.bind(page);
    page.goto = async (url, options) => {
      const response = await goto(url, options);
      await page.waitForFunction(() => document.querySelector('[ngh]') === null);
      return response;
    };
    await use(page);
  },
  errors: [
    async ({ page }, use) => {
      const errors = errorsOf(page);
      await use(errors);
      expect(errors, 'errors in the page').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
