import { readFile } from 'node:fs/promises';

import { expect, test } from '@playwright/test';

import { button, signUp } from './pages';

test('my files: uploaded, downloaded, deleted', async ({ page }) => {
  await signUp(page);
  await page.getByRole('link', { name: 'Files' }).click();
  await expect(page.getByText('No files yet')).toBeVisible();

  const chosen = page.waitForEvent('filechooser');
  await button(page, 'Upload a file').click();
  await (await chosen).setFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('Ship it') });
  const row = page.getByRole('row').filter({ hasText: 'plan.txt' });
  await expect(row).toContainText('7 B');

  const downloaded = page.waitForEvent('download');
  await row.getByRole('button', { name: 'Download plan.txt' }).click();
  const download = await downloaded;
  expect(download.suggestedFilename()).toBe('plan.txt');
  expect(await readFile(await download.path(), 'utf8')).toBe('Ship it');

  await row.getByRole('button', { name: 'Delete plan.txt' }).click();
  await expect(page.getByText('No files yet')).toBeVisible();
});
