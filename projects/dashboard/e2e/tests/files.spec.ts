import { readFile } from 'node:fs/promises';

import { expect, type Page, test } from '@playwright/test';

import { button, signUp } from './pages';

const cell = (page: Page, name: string) => page.getByRole('cell', { name, exact: true });

/** The Files page with two pages of files, mocked: the backend's own tests have more than 100. */
async function twoPages(page: Page) {
  const file = (name: string) => ({ id: name, name, size: 1, contentType: 'text/plain', path: name, public: false, createdAt: '2026-12-25T08:00:00Z' });
  const list = {
    newest: [file('new.txt'), file('newer.txt')],
    oldest: [file('old.txt')],
    /** The lists answer an error. */
    down: false,
    /** Before the next list's answer, which is the list as it was when asked for. */
    wait: undefined as (() => Promise<void>) | undefined,
    /** Before the answer to a deletion. */
    deletion: undefined as Promise<void> | undefined,
  };
  await page.route(/\/api\/storage\/files(\?|$)/, async (route) => {
    if (route.request().method() === 'POST') {
      list.newest.unshift(file('added.txt'));
      return route.fulfill({ status: 201, json: file('added.txt') });
    }
    const older = new URL(route.request().url()).searchParams.get('before') === 'the_100th';
    const files = [...(older ? list.oldest : list.newest)];
    const answer = list.down
      ? { status: 503, json: { error: 'unavailable', message: 'Down for a moment' } }
      : { json: { files, older: older ? null : 'the_100th' } };
    const { wait } = list;
    list.wait = undefined;
    await wait?.();
    return route.fulfill(answer);
  });
  await page.route('**/api/storage/files/*', async (route) => {
    const others = ({ id }: { id: string }) => !route.request().url().endsWith(`/${id}`);
    list.newest = list.newest.filter(others);
    list.oldest = list.oldest.filter(others);
    await list.deletion;
    return route.fulfill({ status: 204 });
  });
  await signUp(page);
  await page.getByRole('link', { name: 'Files' }).click();
  await expect(cell(page, 'new.txt')).toBeVisible();
  return list;
}

test('the older files, and back to the newest, also after a request that failed', async ({ page }) => {
  const list = await twoPages(page);
  list.down = true;
  await button(page, 'Older').click();
  await expect(page.getByText('Down for a moment')).toBeVisible();
  await expect(cell(page, 'new.txt')).toBeVisible();
  list.down = false;
  await button(page, 'Older').click();
  await expect(cell(page, 'old.txt')).toBeVisible();
  await expect(page.getByText('Down for a moment')).toHaveCount(0);
  await expect(cell(page, 'new.txt')).toHaveCount(0);
  await expect(button(page, 'Older')).toBeDisabled();
  list.down = true;
  await button(page, 'Newest').click();
  await expect(page.getByText('Down for a moment')).toBeVisible();
  list.down = false;
  await button(page, 'Newest').click();
  await expect(cell(page, 'new.txt')).toBeVisible();
});

test('a file deleted after Older failed: the page shown is read again, without it', async ({ page }) => {
  const list = await twoPages(page);
  list.down = true;
  await button(page, 'Older').click();
  await expect(page.getByText('Down for a moment')).toBeVisible();
  list.down = false;
  await button(page, 'Delete newer.txt').click();
  await expect(cell(page, 'newer.txt')).toHaveCount(0);
  await expect(cell(page, 'new.txt')).toBeVisible();
  await expect(cell(page, 'old.txt')).toHaveCount(0);
});

/** Holds the next list's answer: `held` once it is asked for, until `release`. */
function holdNext(list: { wait: (() => Promise<void>) | undefined }) {
  let release = () => {};
  const held = new Promise<void>((isHeld) => {
    list.wait = () =>
      new Promise((resolve) => {
        release = resolve;
        isHeld();
      });
  });
  return { held, release: () => release() };
}

async function upload(page: Page): Promise<void> {
  const chosen = page.waitForEvent('filechooser');
  await button(page, 'Upload a file').click();
  await (await chosen).setFiles({ name: 'added.txt', mimeType: 'text/plain', buffer: Buffer.from('1') });
}

for (const [change, from, to] of [
  ['uploaded', 'Older', 'Newest'],
  ['deleted', null, 'Older'],
] as const) {
  test(`a file ${change} while ${to} is on its way: the list has the change`, async ({ page }) => {
    const list = await twoPages(page);
    if (from) await button(page, from).click();
    if (from) await expect(cell(page, 'old.txt')).toBeVisible();
    const { held, release } = holdNext(list);
    await button(page, to).click();
    await held;
    if (change === 'uploaded') {
      await upload(page);
      await expect(cell(page, 'added.txt')).toBeVisible();
    } else {
      await button(page, 'Delete newer.txt').click();
      await expect(cell(page, 'newer.txt')).toHaveCount(0);
      await expect(cell(page, 'old.txt')).toBeVisible();
    }
    release();
    await page.waitForTimeout(300); // the late answer changes nothing
    await expect(cell(page, change === 'uploaded' ? 'added.txt' : 'old.txt')).toBeVisible();
    await expect(cell(page, 'newer.txt')).toHaveCount(change === 'uploaded' ? 1 : 0);
  });
}

test('a deletion that ends after an upload: the newest files all the same', async ({ page }) => {
  const list = await twoPages(page);
  await button(page, 'Older').click();
  let deleted = () => {};
  list.deletion = new Promise((resolve) => (deleted = resolve));
  await button(page, 'Delete old.txt').click();
  const { held, release } = holdNext(list);
  await upload(page);
  await held;
  deleted();
  await expect(cell(page, 'added.txt')).toBeVisible();
  release();
  await expect(cell(page, 'new.txt')).toBeVisible();
});

test('a file deleted, then a list that fails: the file is gone, and Newest reads the list again', async ({ page }) => {
  const list = await twoPages(page);
  list.down = true;
  await button(page, 'Delete newer.txt').click();
  await expect(page.getByText('Down for a moment')).toBeVisible();
  await expect(cell(page, 'newer.txt')).toHaveCount(0);
  await expect(cell(page, 'new.txt')).toBeVisible();
  list.down = false;
  await button(page, 'Newest').click();
  await expect(page.getByText('Down for a moment')).toHaveCount(0);
  await expect(cell(page, 'new.txt')).toBeVisible();
  await expect(cell(page, 'newer.txt')).toHaveCount(0);
});

test('the last of the older files deleted: there are newer ones', async ({ page }) => {
  await twoPages(page);
  await button(page, 'Older').click();
  await button(page, 'Delete old.txt').click();
  await expect(page.getByText('No older files')).toBeVisible();
  await button(page, 'Newest').click();
  await expect(cell(page, 'new.txt')).toBeVisible();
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
