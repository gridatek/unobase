import { expect, test } from '@playwright/test';
import { PASSWORD, uniqueEmail } from '../helpers';

// The client reads dates as Temporal values (docs/database/types.md). A browser without Temporal (Safari before 27.3)
// gets the polyfill the app loads first (main.ts): the same app, the same values.
test('a browser without Temporal: the polyfill gives it one, and the dates are read', async ({ page }) => {
  await page.addInitScript(() => {
    delete (globalThis as { Temporal?: unknown }).Temporal;
  });
  const email = uniqueEmail();
  await page.goto('/');
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('signup').click();
  await expect(page.getByTestId('current-user')).toContainText(email);

  // Projects (created_at, through the values map) and files (createdAt, the client's own) hold dates.
  await page.getByTestId('project-name').fill('Dated project');
  await page.getByTestId('create-project').click();
  await expect(page.getByTestId('projects')).toContainText('Dated project');
  await page.getByTestId('file-input').setInputFiles({ name: 'dated.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
  await expect(page.getByTestId('files')).toContainText('dated.txt');
  expect(await page.evaluate(() => typeof (globalThis as { Temporal?: unknown }).Temporal)).toBe('object');
});
