import { randomUUID } from 'node:crypto';

import { type Browser, expect, type Page, test } from '@playwright/test';

import { ADMIN, button, field, logIn, logOut, open, PASSWORD, signUp, someoneElse, uniqueEmail } from './pages';

/** The dashboard's pages (docs/features/admin.md): Better Auth's endpoints for the users, /api/admin for the rest. */

const row = (page: Page, text: string) => page.getByRole('row').filter({ hasText: text });

/** The local seed's admin, with this user's panel open. */
async function manage(page: Page, email: string) {
  await logIn(page, ADMIN);
  await open(page, 'Users');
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

/** A call by the page's own user, past the page. */
const send = (page: Page, path: string, data = {}) =>
  page.request.post(path, { data, headers: { Origin: new URL(page.url()).origin } });

/** Accounts made by the admin, in the order of their addresses: what these have in common, and each. */
async function made(page: Page, many: number, start = 'b') {
  const tag = randomUUID().slice(0, 8);
  const make = async (name: string) => {
    const email = `${tag}-${name}@example.com`;
    expect((await send(page, '/api/auth/admin/create-user', { email, name: 'Ada Lovelace' })).ok()).toBe(true);
    return email;
  };
  const emails: string[] = [];
  for (let i = 1; i <= many; i++) emails.push(await make(`${start}${String(i).padStart(2, '0')}`));
  return { tag, emails, make };
}

test('for admins only', async ({ page }) => {
  const email = await signUp(page);
  for (const path of ['/', '/users']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name: `${email} isn't an admin of local` })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Users' })).toHaveCount(0);
  }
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
  await open(phone, 'Users');
  await expect(phone.getByRole('heading', { name: 'Users' })).toBeVisible();
  await phone.context().close();
});

test('one\'s own admin role: asked first, then no more pages', async ({ page, browser }) => {
  const { phone, email } = await signedUp(browser);
  const user = await manage(page, email);
  await user.getByRole('switch', { name: 'Admin' }).check();
  await expect(page.getByText(`${email} is an admin`)).toBeVisible();

  await phone.goto('/users');
  const own = await openUser(phone, email);
  const admin = own.getByRole('switch', { name: 'Admin' });
  const sure = phone.getByRole('alertdialog');
  await admin.click();
  await sure.getByRole('button', { name: 'Cancel' }).click();
  await expect(sure).toHaveCount(0);
  await expect(admin).toBeChecked();
  await admin.click();
  await sure.getByRole('button', { name: 'Leave the admins' }).click();
  await expect(phone.getByRole('heading', { name: `${email} isn't an admin of local` })).toBeVisible();
  await expect(phone.getByRole('link', { name: 'Users' })).toHaveCount(0);
  await phone.context().close();
});

test('what fails is said: a refusal, no connection, sessions that can\'t be read', async ({ page }) => {
  await logIn(page, ADMIN);
  await expect(page.getByTestId('current-user')).toHaveText(ADMIN);
  const { emails } = await made(page, 1);
  await page.route('**/api/auth/admin/list-user-sessions', (route) => route.fulfill({ status: 500, json: { message: 'Broken' } }));
  await open(page, 'Users');
  const user = await openUser(page, emails[0]!);
  await expect(user.getByRole('alert')).toHaveText('Broken');
  await expect(user.getByText('Logged in nowhere')).toHaveCount(0);

  await page.route('**/api/admin/users/*/roles', (route) => route.fulfill({ status: 409, json: { error: 'conflict', message: 'Not now' } }));
  await user.getByRole('switch', { name: 'Admin' }).click();
  await expect(page.getByText('Not now')).toBeVisible();
  await expect(user.getByRole('switch', { name: 'Admin' })).not.toBeChecked();

  await page.route('**/api/auth/admin/ban-user', (route) => route.abort());
  await user.getByLabel('Reason').fill('Spam');
  await user.getByRole('button', { name: 'Ban', exact: true }).click();
  await expect(page.getByText('No connection to the server')).toBeVisible();
  await expect(user.getByLabel('Reason')).toHaveValue('Spam');
});

test('the session ended elsewhere: the login, then the same page', async ({ page }) => {
  await logIn(page, ADMIN);
  await open(page, 'Users');
  await expect(page.getByRole('row')).not.toHaveCount(0);
  expect((await send(page, '/api/auth/sign-out')).ok()).toBe(true);
  await field(page, 'Search by email').fill('ada');
  await expect(page).toHaveURL(/\/login\?returnTo=%2Fusers$/);
  await field(page, 'Email').fill(ADMIN);
  await field(page, 'Password').fill(PASSWORD);
  await button(page, 'Log in').click();
  await expect(page).toHaveURL(/:\d+\/users$/);
});

test('users by address, a page at a time: the panel stays while the list moves, and no page is left empty', async ({ page }) => {
  await logIn(page, ADMIN);
  await expect(page.getByTestId('current-user')).toHaveText(ADMIN);
  const { tag, emails, make } = await made(page, 20);
  await open(page, 'Users');
  await field(page, 'Search by email').fill(tag);
  await expect(page.getByText('20 in all')).toBeVisible();
  await expect(page.getByRole('row').nth(1)).toContainText(emails[0]!);

  // The last of this page: someone new, before them, moves them to the next one.
  await button(page, `Manage ${emails[19]}`).click();
  const user = page.getByRole('dialog', { name: 'Ada Lovelace' });
  await make('a');
  await user.getByRole('button', { name: 'Ban', exact: true }).click();
  await expect(user.getByText('Banned until an admin lifts it')).toBeVisible();
  await expect(page.getByText('21 in all')).toBeVisible();
  await expect(user).toContainText(emails[19]!);
  await user.getByRole('button', { name: 'Close' }).click();

  await button(page, 'Next').click();
  await button(page, `Manage ${emails[19]}`).click();
  await user.getByRole('button', { name: 'Delete the account' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('20 in all')).toBeVisible();
  await expect(page.getByRole('row').nth(1)).toContainText(`${tag}-a@example.com`);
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

test('acting as a user: their account; then back', async ({ page, browser }) => {
  const { phone, email } = await signedUp(browser);
  const user = await manage(page, email);
  await user.getByRole('button', { name: 'Act as this user' }).click();
  await expect(page.getByTestId('current-user')).toHaveText(email);
  await expect(page.getByRole('heading', { name: `${email} isn't an admin of local` })).toBeVisible();
  await open(page, 'My account');
  await expect(page.getByRole('region', { name: 'Profile' }).getByLabel('Name')).toHaveValue('Ada Lovelace');

  // Not without a connection: still this user, and told so.
  await page.route('**/api/auth/admin/stop-impersonating', (route) => route.abort());
  await button(page, 'Back to my account').click();
  await expect(page.getByText('No connection to the server. Try again.')).toBeVisible();
  await expect(page.getByTestId('current-user')).toHaveText(email);
  await page.unroute('**/api/auth/admin/stop-impersonating');

  // From the page they come back to.
  await page.goto('/users');
  await expect(page.getByRole('heading', { name: `${email} isn't an admin of local` })).toBeVisible();
  await button(page, 'Back to my account').click();
  await expect(page.getByTestId('current-user')).toHaveText(ADMIN);
  await expect(page.getByRole('heading', { name: 'Users' })).toBeVisible();
  await phone.context().close();
});

test('a new user, who logs in', async ({ page }) => {
  await logIn(page, ADMIN);
  await open(page, 'Users');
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
  await expect(page.getByText(/^\s*Unobase \d+\.\d+\.\d+, last migration V1\s*$/)).toBeVisible();

  await admin.getByRole('link', { name: 'Emails' }).click();
  await field(page, 'Search by address').fill(email);
  await expect(page.getByRole('row')).toHaveCount(2);
  await expect(row(page, email)).toContainText('Confirm your email address');
  await expect(row(page, email)).toContainText('done');

  await admin.getByRole('link', { name: 'Jobs' }).click();
  await expect(row(page, 'delete_unconfirmed_accounts')).toContainText('0 3 * * *');

  await admin.getByRole('link', { name: 'Files' }).click();
  await field(page, "Search by owner's address").fill(email);
  await expect(page.getByRole('row')).toHaveCount(2);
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
    email: null,
  };
  await page.route('**/api/admin/jobs?*', (route) => route.fulfill({ json: { jobs: [job], older: null } }));
  await page.route('**/api/admin/jobs/42/retry', (route) => {
    job.status = 'pending';
    return route.fulfill({ status: 204 });
  });
  await logIn(page, ADMIN);
  await open(page, 'Jobs');
  await expect(row(page, 'rebuild_report')).toContainText('No table reports');
  await button(page, 'Retry job 42').click();
  await expect(row(page, 'rebuild_report')).toContainText('pending');
  await expect(button(page, 'Retry job 42')).toHaveCount(0);
});

test('the overview opens the failed jobs, and the emails not sent', async ({ page }) => {
  await logIn(page, ADMIN);
  const menu = page.getByRole('navigation', { name: 'Main' });
  for (const [card, list] of [
    ['Failed jobs', 'Jobs'],
    ['Emails not sent', 'Emails'],
  ] as const) {
    await menu.getByRole('link', { name: 'Overview' }).click();
    const asked = page.waitForRequest(/\/api\/admin\/(jobs|emails)\?/);
    await page.getByRole('link', { name: card }).click();
    expect(new URL((await asked).url()).searchParams.get('status'), card).toBe('failed');
    await expect(page.getByRole('heading', { name: list, exact: true })).toBeVisible();
    await expect(page.getByLabel('Status')).toHaveValue('failed');
    await expect(menu.getByRole('link', { name: list })).toHaveAttribute('aria-current', 'page');

    // Another status, kept by a reload; then all of them, by the menu.
    await page.getByLabel('Status').selectOption('done');
    await page.reload();
    await expect(page.getByLabel('Status')).toHaveValue('done');
    await menu.getByRole('link', { name: list }).click();
    await expect(page.getByLabel('Status')).toHaveValue('');
  }
});

const job = (id: number, status: string) => ({
  id,
  kind: `report_${id}`,
  status,
  runAs: 'system',
  userEmail: null,
  attempts: 1,
  maxAttempts: 5,
  runAt: '2026-12-25T10:00:00Z',
  createdAt: '2026-12-25T08:00:00Z',
  finishedAt: null,
  lastError: null,
  email: null,
});

// Nor can hundreds of them, which the backend's own tests have.
test('the older jobs; all the failed ones run again, once confirmed', async ({ page }) => {
  let failed = [job(7, 'failed'), job(6, 'failed')];
  await page.route('**/api/admin/jobs?*', (route) => {
    const asked = new URL(route.request().url()).searchParams;
    if (asked.get('status') === 'failed') return route.fulfill({ json: { jobs: failed, older: null } });
    const older = asked.get('before') === '102';
    return route.fulfill({ json: older ? { jobs: [job(1, 'done')], older: null } : { jobs: [job(102, 'done')], older: '102' } });
  });
  await page.route('**/api/admin/jobs/retry?*', (route) => {
    failed = [];
    return route.fulfill({ json: { retried: 2 } });
  });
  await logIn(page, ADMIN);
  await open(page, 'Jobs');
  await expect(row(page, 'report_102')).toBeVisible();
  await button(page, 'Older').click();
  await expect(row(page, 'report_1')).toHaveCount(1);
  await expect(row(page, 'report_102')).toHaveCount(0);
  await expect(button(page, 'Older')).toBeDisabled();
  await button(page, 'Newest').click();
  await expect(row(page, 'report_102')).toBeVisible();

  await expect(button(page, 'Retry all failed')).toHaveCount(0);
  await page.getByLabel('Status').selectOption('failed');
  await button(page, 'Retry all failed').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Retry all' }).click();
  await expect(page.getByText('2 run again')).toBeVisible();
  await expect(page.getByText('No jobs')).toBeVisible();
});

test('a job retried after another status failed to load: the newest with that status, none skipped', async ({ page }) => {
  let down = false;
  await page.route('**/api/admin/jobs?*', (route) => {
    const asked = new URL(route.request().url()).searchParams;
    if (down) return route.fulfill({ status: 503, json: { error: 'unavailable', message: 'Down for a moment' } });
    if (asked.get('status') === 'done') return route.fulfill({ json: { jobs: [job(asked.get('before') ? 50 : 300, 'done')], older: null } });
    const older = asked.get('before') === '102';
    return route.fulfill({ json: older ? { jobs: [job(7, 'failed')], older: null } : { jobs: [job(102, 'done')], older: '102' } });
  });
  await page.route('**/api/admin/jobs/7/retry', (route) => route.fulfill({ status: 204 }));
  await logIn(page, ADMIN);
  await open(page, 'Jobs');
  await button(page, 'Older').click();
  await expect(row(page, 'report_7')).toBeVisible();
  down = true;
  await page.getByLabel('Status').selectOption('done');
  await expect(page.getByText('Down for a moment')).toBeVisible();
  down = false;
  await button(page, 'Retry job 7').click();
  await expect(row(page, 'report_300')).toBeVisible();
});
