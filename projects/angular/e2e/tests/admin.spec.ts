import { type Browser, expect, type Page, test } from '@playwright/test';

import { ADMIN, addNote, button, field, logIn, logOut, notes, PASSWORD, signUp, someoneElse, uniqueEmail } from './pages';

/** The app's admin pages (docs/features/admin.md): Better Auth's endpoints for the users, /api/admin for the rest. */

const row = (page: Page, text: string) => page.getByRole('row').filter({ hasText: text });

/** The local seed's admin, with this user's panel open. */
async function manage(page: Page, email: string) {
  await logIn(page, ADMIN);
  await page.getByRole('link', { name: 'Users' }).click();
  return openUser(page, email);
}

async function openUser(page: Page, email: string) {
  await field(page, 'Search by email').fill(email);
  await expect(row(page, email)).toHaveCount(1);
  await row(page, email).getByRole('button', { name: `Manage ${email}` }).click();
  return page.getByRole('dialog', { name: 'Ada Lovelace' });
}

async function signedUp(browser: Browser) {
  const { page, email } = await someoneElse(browser);
  return { phone: page, email };
}

test('for admins only', async ({ page }) => {
  await signUp(page);
  await expect(page.getByRole('link', { name: 'Users' })).toHaveCount(0);
  await page.goto('/admin/users');
  await expect(page).toHaveURL(/:\d+\/$/);
  for (const path of ['/api/auth/admin/list-users', '/api/admin/jobs']) {
    expect((await page.request.get(path)).status(), path).toBe(403);
  }
});

test('a user: banned, back, made an admin', async ({ page, browser }) => {
  const { phone, email } = await signedUp(browser);
  const user = await manage(page, email);
  await user.getByLabel('Reason').fill('Spam');
  await user.getByRole('button', { name: 'Ban', exact: true }).click();
  await expect(user.getByText('Banned until an admin lifts it: Spam')).toBeVisible();
  await expect(user.getByText('Logged in nowhere')).toBeVisible();

  await phone.goto('/');
  await expect(phone).toHaveURL(/\/login/);
  await logIn(phone, email);
  await expect(phone.getByRole('alert')).toContainText('You have been banned');

  await user.getByRole('button', { name: 'Lift the ban' }).click();
  await expect(user.getByRole('button', { name: 'Ban', exact: true })).toBeVisible();
  await logIn(phone, email);
  await expect(phone.getByTestId('current-user')).toHaveText(email);

  await user.getByRole('switch', { name: 'Admin' }).check();
  await expect(page.getByText(`${email} is an admin`)).toBeVisible();
  await phone.goto('/');
  await phone.getByRole('link', { name: 'Users' }).click();
  await expect(phone.getByRole('heading', { name: 'Users' })).toBeVisible();
  await phone.context().close();
});

test('a user: logged out, a new password, deleted', async ({ page, browser }) => {
  const { phone, email } = await signedUp(browser);
  const user = await manage(page, email);
  await user.getByRole('button', { name: 'End this session' }).click();
  await expect(user.getByText('Logged in nowhere')).toBeVisible();
  await phone.goto('/');
  await expect(phone).toHaveURL(/\/login/);

  await user.getByLabel('New password').fill('another-horse-battery');
  await user.getByRole('button', { name: 'Set the password' }).click();
  await expect(page.getByText(`${email} has a new password`)).toBeVisible();
  await logIn(phone, email, 'another-horse-battery');
  await expect(phone.getByTestId('current-user')).toHaveText(email);

  await user.getByRole('button', { name: 'Delete the account' }).click();
  const sure = page.getByRole('alertdialog');
  await expect(sure).toContainText(email);
  await sure.getByRole('button', { name: 'Delete' }).click();
  await expect(user).toHaveCount(0);
  await expect(page.getByText('No users')).toBeVisible();
  await phone.context().close();
});

test('acting as a user: their notes; then back', async ({ page, browser }) => {
  const { phone, email } = await signedUp(browser);
  await addNote(phone, 'Only mine');
  const user = await manage(page, email);
  await user.getByRole('button', { name: 'Act as this user' }).click();
  await expect(page.getByTestId('current-user')).toHaveText(email);
  await expect(notes(page)).toHaveText(['Only mine']);
  await button(page, 'Back to my account').click();
  await expect(page.getByTestId('current-user')).toHaveText(ADMIN);
  await expect(page.getByRole('heading', { name: 'Users' })).toBeVisible();
  await phone.context().close();
});

test('a new user, who logs in', async ({ page }) => {
  await logIn(page, ADMIN);
  await page.getByRole('link', { name: 'Users' }).click();
  const email = uniqueEmail();
  await button(page, 'New user').click();
  const dialog = page.getByRole('dialog', { name: 'New user' });
  await dialog.getByLabel('Name', { exact: true }).fill('Grace Hopper');
  await dialog.getByLabel('Email', { exact: true }).fill(email);
  await dialog.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(dialog).toHaveCount(0);
  await field(page, 'Search by email').fill(email);
  await expect(row(page, email)).toContainText('Grace Hopper');
  await logOut(page);
  await logIn(page, email);
  await expect(page.getByTestId('current-user')).toHaveText(email);
});

test('the overview, the emails, the schedule and the files', async ({ page, browser }) => {
  const { phone, email } = await signedUp(browser);
  const file = { name: 'report.txt', mimeType: 'text/plain', buffer: Buffer.from('Hello') };
  expect((await phone.request.post('/api/storage/files', { multipart: { file } })).ok()).toBe(true);
  await phone.context().close();

  await logIn(page, ADMIN);
  const admin = page.getByRole('navigation', { name: 'Main' });
  await admin.getByRole('link', { name: 'Overview' }).click();
  await expect(page.getByTestId('users')).toHaveText(/^[1-9]\d*$/);
  await expect(page.getByTestId('files')).toHaveText(/^[1-9]\d*$/);

  await admin.getByRole('link', { name: 'Emails' }).click();
  await expect(row(page, email)).toContainText('Confirm your email address');
  await expect(row(page, email)).toContainText('done');

  await admin.getByRole('link', { name: 'Jobs' }).click();
  await expect(row(page, 'delete_unconfirmed_accounts')).toContainText('0 3 * * *');

  await admin.getByRole('link', { name: 'All files' }).click();
  await expect(row(page, email)).toContainText('report.txt');
});

// A job that failed 12 times in 2 hours can't be made here: its answer is, the page's part is real.
test('a failed job runs again', async ({ page }) => {
  const job = {
    id: 42,
    kind: 'rebuild_report',
    status: 'failed',
    runAs: 'system',
    userEmail: null,
    attempts: 12,
    maxAttempts: 12,
    runAt: '2026-12-25T10:00:00Z',
    createdAt: '2026-12-25T08:00:00Z',
    lastError: 'No table reports',
    payload: {},
  };
  await page.route('**/api/admin/jobs?*', (route) => route.fulfill({ json: [job] }));
  await page.route('**/api/admin/jobs/42/retry', (route) => {
    job.status = 'pending';
    return route.fulfill({ status: 204 });
  });
  await logIn(page, ADMIN);
  await page.getByRole('link', { name: 'Jobs' }).click();
  await expect(row(page, 'rebuild_report')).toContainText('No table reports');
  await button(page, 'Retry job 42').click();
  await expect(row(page, 'rebuild_report')).toContainText('pending');
  await expect(button(page, 'Retry job 42')).toHaveCount(0);
});
