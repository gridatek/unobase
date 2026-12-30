import { readFile } from 'node:fs/promises';

import { expect, test } from '@playwright/test';

import { button, signUp } from './pages';

// Mocked: the backend's own tests have more than 100 files.
test('the older files, and back to the newest, also after a request that failed', async ({ page }) => {
  const file = (name: string) => ({ id: name, name, size: 1, contentType: 'text/plain', path: name, public: false, createdAt: '2026-12-25T08:00:00Z' });
  const [first, last] = [{ files: [file('new.txt')], older: 'the_100th' }, { files: [file('old.txt')], older: null }];
  let down = false;
  await page.route(/\/api\/storage\/files(\?|$)/, (route) =>
    down
      ? route.fulfill({ status: 503, json: { error: 'unavailable', message: 'Down for a moment' } })
      : route.fulfill({ json: new URL(route.request().url()).searchParams.get('before') === 'the_100th' ? last : first }),
  );
  await signUp(page);
  await page.getByRole('link', { name: 'Files' }).click();
  await expect(page.getByRole('cell', { name: 'new.txt', exact: true })).toBeVisible();
  down = true;
  await button(page, 'Older').click();
  await expect(page.getByText('Down for a moment')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'new.txt', exact: true })).toBeVisible();
  down = false;
  await button(page, 'Older').click();
  await expect(page.getByRole('cell', { name: 'old.txt', exact: true })).toBeVisible();
  await expect(page.getByText('Down for a moment')).toHaveCount(0);
  await expect(page.getByRole('cell', { name: 'new.txt', exact: true })).toHaveCount(0);
  await expect(button(page, 'Older')).toBeDisabled();
  down = true;
  await button(page, 'Newest').click();
  await expect(page.getByText('Down for a moment')).toBeVisible();
  down = false;
  await button(page, 'Newest').click();
  await expect(page.getByRole('cell', { name: 'new.txt', exact: true })).toBeVisible();
});

test('a file deleted after Older failed: the page shown is read again, without it', async ({ page }) => {
  const file = (name: string) => ({ id: name, name, size: 1, contentType: 'text/plain', path: name, public: false, createdAt: '2026-12-25T08:00:00Z' });
  let files = [file('kept.txt'), file('gone.txt')];
  let down = false;
  await page.route(/\/api\/storage\/files(\?|$)/, (route) => {
    if (down) return route.fulfill({ status: 503, json: { error: 'unavailable', message: 'Down for a moment' } });
    const older = new URL(route.request().url()).searchParams.has('before');
    return route.fulfill({ json: older ? { files: [file('old.txt')], older: null } : { files, older: 'the_100th' } });
  });
  await page.route('**/api/storage/files/gone.txt', (route) => {
    files = files.filter(({ id }) => id !== 'gone.txt');
    return route.fulfill({ status: 204 });
  });
  await signUp(page);
  await page.getByRole('link', { name: 'Files' }).click();
  await expect(page.getByRole('cell', { name: 'gone.txt', exact: true })).toBeVisible();
  down = true;
  await button(page, 'Older').click();
  await expect(page.getByText('Down for a moment')).toBeVisible();
  down = false;
  await button(page, 'Delete gone.txt').click();
  await expect(page.getByRole('cell', { name: 'gone.txt', exact: true })).toHaveCount(0);
  await expect(page.getByRole('cell', { name: 'kept.txt', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'old.txt', exact: true })).toHaveCount(0);
});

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
