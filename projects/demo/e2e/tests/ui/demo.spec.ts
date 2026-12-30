import { readFile } from 'node:fs/promises';
import { expect, type Page, test } from '@playwright/test';
import { createClient } from '@unobase/client';
import type { Database } from '../../../shared/types';
import { baseURL, loginWith, PASSWORD, uniqueEmail } from '../helpers';

test('an interrupted login configuration request offers a way to start again', async ({ page }) => {
  await page.route('**/api/auth/config', (route) => route.abort(), { times: 1 });
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('could not start');
  await page.getByRole('button', { name: 'Reload' }).click();
  await expect(page.getByTestId('email')).toBeVisible();
});

// Mocked: the backend's own tests have more than 100 files.
test('the older files are added to the list', async ({ page }) => {
  const file = (name: string) => ({ id: name, name, size: 1, contentType: 'text/plain', path: name, public: false, createdAt: '2026-12-25T08:00:00Z' });
  await page.route(/\/api\/storage\/files(\?|$)/, (route) => {
    const before = new URL(route.request().url()).searchParams.get('before');
    return route.fulfill({
      json: before === 'the_100th' ? { files: [file('old.txt')], older: null } : { files: [file('new.txt')], older: 'the_100th' },
    });
  });
  await page.goto('/');
  await page.getByTestId('email').fill(uniqueEmail());
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('signup').click();
  const files = page.getByTestId('files').getByRole('listitem');
  await expect(files).toHaveCount(1);
  await page.getByTestId('older-files').click();
  await expect(files).toHaveText([/new\.txt/, /old\.txt/]);
  await expect(page.getByTestId('older-files')).toHaveCount(0);
});

/** Older files, clicked twice: the page's list, and what gives each click its answer, the list as it was then or an error. */
async function olderFilesTwice(page: Page) {
  const file = (name: string) => ({ id: name, name, size: 1, contentType: 'text/plain', path: name, public: false, createdAt: '2026-12-25T08:00:00Z' });
  const answers: ((status: number) => void)[] = [];
  await page.route(/\/api\/storage\/files(\?|$)/, async (route) => {
    if (!new URL(route.request().url()).searchParams.has('before')) {
      return route.fulfill({ json: { files: [file('new.txt')], older: 'the_100th' } });
    }
    const status = await new Promise<number>((resolve) => answers.push(resolve));
    return route.fulfill({
      status,
      json: status === 200 ? { files: [file('old.txt')], older: null } : { error: 'unavailable', message: 'Down for a moment' },
    });
  });
  await page.route('**/api/storage/files/old.txt', (route) => route.fulfill({ status: 204 }));
  await page.goto('/');
  await page.getByTestId('email').fill(uniqueEmail());
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('signup').click();
  const files = page.getByTestId('files').getByRole('listitem');
  await page.getByTestId('older-files').dblclick();
  await expect.poll(() => answers.length).toBe(2);
  return { files, answers };
}

for (const failing of [0, 1]) {
  test(`Older files clicked twice, click ${failing + 1} fails: the files, and no error`, async ({ page }) => {
    const { files, answers } = await olderFilesTwice(page);
    answers[0]!(failing === 0 ? 503 : 200);
    if (failing === 0) await expect(page.getByText('Down for a moment')).toBeVisible();
    else await expect(files).toHaveText([/new\.txt/, /old\.txt/]);
    answers[1]!(failing === 1 ? 503 : 200);
    await page.waitForTimeout(300);
    await expect(files).toHaveText([/new\.txt/, /old\.txt/]);
    await expect(page.getByText('Down for a moment')).toHaveCount(0);
  });
}

test('an older file deleted before the answer to a second click: it stays deleted', async ({ page }) => {
  const { files, answers } = await olderFilesTwice(page);
  answers[0]!(200);
  await expect(files).toHaveText([/new\.txt/, /old\.txt/]);
  await files.filter({ hasText: 'old.txt' }).getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByTestId('older-files')).toBeVisible(); // read again from the start
  answers[1]!(200);
  await page.waitForTimeout(300); // the late answer changes nothing
  await expect(files).toHaveText([/new\.txt/]);
});

test('saving a project keeps the next name typed while waiting', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('email').fill(uniqueEmail());
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('signup').click();
  const name = page.getByTestId('project-name');
  await name.fill('First project');
  await page.route('**/api/rpc/create_project', async (route) => {
    await name.fill('Next project');
    await route.continue();
  });
  await page.getByTestId('create-project').click();
  await expect(page.getByTestId('projects')).toContainText('First project');
  await expect(name).toHaveValue('Next project');
});

test('the app calls the backend of its config.json (docs/deploy/README.md)', async ({ page }) => {
  // E2E_BACKEND_URL: the backend on another origin (CI's S3 jobs); unset, the page's own origin.
  const expected = process.env['E2E_BACKEND_URL'] || new URL(baseURL()).origin;
  const request = page.waitForRequest((r) => new URL(r.url()).pathname === '/api/auth/get-session');
  await page.goto('/');
  expect(new URL((await request).url()).origin).toBe(expected);
});

test('a profile picture, from upload to the page, read straight from the storage (docs/features/storage.md)', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId('email').fill(uniqueEmail());
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('signup').click();
  await expect(page.getByTestId('no-avatar')).toBeVisible();

  // A 3×2 PNG.
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWP4z8AAQVDqPwMDAEHSBfsYFwTiAAAAAElFTkSuQmCC',
    'base64',
  );
  await page.getByTestId('avatar-input').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: png });
  const avatar = page.getByTestId('avatar');
  await expect(avatar).toBeVisible();
  // Loaded by the browser, from the public bucket in CI's S3 jobs (E2E_STORAGE_URL), else from the backend.
  const expected =
    process.env['E2E_STORAGE_URL'] || `${process.env['E2E_BACKEND_URL'] || new URL(baseURL()).origin}/api/storage/public`;
  const src = await avatar.evaluate((img: HTMLImageElement) => img.src);
  expect(src.startsWith(`${expected}/`)).toBe(true);
  await expect.poll(() => avatar.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])).toEqual([256, 256]);

  // Changing it replaces it, and deletes the previous file.
  await page.getByTestId('avatar-input').setInputFiles({ name: 'me2.png', mimeType: 'image/png', buffer: png });
  await expect.poll(() => avatar.evaluate((img: HTMLImageElement) => img.src)).not.toBe(src);
  await expect(page.getByTestId('files').getByText('me.webp', { exact: true })).toHaveCount(0);
  await expect(page.getByTestId('files')).toContainText('me2.webp');

  // Still there after a reload.
  await page.reload();
  await expect(page.getByTestId('avatar')).toBeVisible();
});

test('sign up, create a project, upload a file, log out and log back in', async ({ page }) => {
  const email = uniqueEmail();
  await page.goto('/');

  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('signup').click();
  await expect(page.getByTestId('current-user')).toContainText(email);

  await page.getByTestId('project-name').fill('My first project');
  await page.getByTestId('create-project').click();
  await expect(page.getByTestId('projects')).toContainText('My first project');

  await page.getByTestId('file-input').setInputFiles({
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('some notes'),
  });
  await expect(page.getByTestId('files')).toContainText('notes.txt');

  const [request, download] = await Promise.all([
    page.waitForRequest(/\/api\/storage\/files\/[^/]+$/),
    page.waitForEvent('download'),
    page.getByTestId('files').getByText('notes.txt', { exact: true }).click(),
  ]);
  expect(new URL(request.url()).origin).toBe(process.env['E2E_BACKEND_URL'] || new URL(baseURL()).origin);
  expect(download.suggestedFilename()).toBe('notes.txt');
  expect(await readFile(await download.path(), 'utf8')).toBe('some notes');

  await page.getByTestId('logout').click();
  await expect(page.getByTestId('email')).toBeVisible();

  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('login').click();
  await expect(page.getByTestId('projects')).toContainText('My first project');
  await expect(page.getByTestId('files')).toContainText('notes.txt');
});

test('a wrong password shows an error', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('email').fill(uniqueEmail());
  await page.getByTestId('password').fill('wrong-password');
  await page.getByTestId('login').click();
  await expect(page.getByTestId('error')).toContainText('Invalid email or password');
});

test('the API documentation link is only in development builds', async ({ page }) => {
  // The stack under test runs the production build (nginx) and the backend outside dev mode, which serves no /api/docs.
  await page.goto('/');
  await expect(page.getByTestId('email')).toBeVisible();
  await expect(page.getByTestId('api-docs')).toHaveCount(0);
});

test('the project list updates live when a project is created elsewhere', async ({ page }) => {
  const email = uniqueEmail();
  await page.goto('/');
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('signup').click();
  await expect(page.getByTestId('current-user')).toContainText(email);
  await expect(page.getByTestId('projects')).toContainText('No projects yet');

  // The same user on another device (the TypeScript client in Node, token mode).
  const elsewhere = createClient<Database>({ backendUrl: baseURL() });
  await loginWith(elsewhere, email);
  await elsewhere.rpc('create_project', { project_name: 'Made elsewhere' });

  // No reload: the user's own channel (docs/features/realtime.md) refreshes the list.
  await expect(page.getByTestId('projects')).toContainText('Made elsewhere', {
    timeout: 10_000,
  });
});

test('lobby messages reach the other users who are there, live', async ({ browser }) => {
  // Two users, each in their own browser context (own cookie).
  const emails = [uniqueEmail(), uniqueEmail()];
  const pages: Page[] = [];
  for (const email of emails) {
    const page = await (await browser.newContext()).newPage();
    await page.goto('/');
    await page.getByTestId('email').fill(email);
    await page.getByTestId('password').fill(PASSWORD);
    await page.getByTestId('signup').click();
    await expect(page.getByTestId('current-user')).toBeVisible();
    pages.push(page);
  }
  const [alice, bob] = pages as [Page, Page];

  // Messages reach only who is there when they are sent: wait until both have joined (each sees both in the
  // presence list), or Bob could join just after Alice's message and miss it.
  for (const page of pages) {
    for (const email of emails) {
      await expect(page.getByTestId('lobby-here')).toContainText(email, {
        timeout: 10_000,
      });
    }
  }

  // Joining takes a moment after login: send until it is accepted.
  await expect(async () => {
    await alice.getByTestId('lobby-message').fill('Hello from Alice');
    await alice.getByTestId('lobby-send').click();
    await expect(alice.getByTestId('lobby-message')).toHaveValue('', {
      timeout: 500,
    });
  }).toPass({ timeout: 10_000 });

  await expect(bob.getByTestId('lobby')).toContainText('Hello from Alice', {
    timeout: 10_000,
  });
  await expect(alice.getByTestId('lobby')).toContainText('Hello from Alice');
});

test('the lobby shows who is there (presence), and who left', async ({ browser }) => {
  const emails = [uniqueEmail(), uniqueEmail()];
  const pages: Page[] = [];
  for (const email of emails) {
    const page = await (await browser.newContext()).newPage();
    await page.goto('/');
    await page.getByTestId('email').fill(email);
    await page.getByTestId('password').fill(PASSWORD);
    await page.getByTestId('signup').click();
    await expect(page.getByTestId('current-user')).toBeVisible();
    pages.push(page);
  }
  const [alice, bob] = pages as [Page, Page];
  for (const page of pages) {
    await expect(page.getByTestId('lobby-here')).toContainText(emails[0]!, {
      timeout: 10_000,
    });
    await expect(page.getByTestId('lobby-here')).toContainText(emails[1]!, {
      timeout: 10_000,
    });
  }

  await bob.getByTestId('logout').click();
  await expect(alice.getByTestId('lobby-here')).not.toContainText(emails[1]!, {
    timeout: 10_000,
  });
  await expect(alice.getByTestId('lobby-here')).toContainText(emails[0]!);
});
