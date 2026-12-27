import { expect, type Locator, type Page, test } from '@playwright/test';

import { emailLink, mailpitUrl } from '../../../demo/e2e/tests/mailpit';
import { totp } from '../../../demo/e2e/tests/totp';
import { addNote, button, field, PASSWORD, signIn, signOut, signUp } from './pages';

/** Better Auth UI's own screens, unchanged, on an Unobase backend (docs/auth/better-auth.md). */
const NEW_PASSWORD = 'another-horse-battery';

test('saving a note keeps the next draft typed while waiting', async ({ page }) => {
  await signUp(page);
  const input = page.getByLabel('New note');
  await page.route('**/api/rpc/add_note', async (route) => {
    await input.fill('Next draft');
    await route.continue();
  });
  await addNote(page, 'First note');
  await expect(input).toHaveValue('Next draft');
});

test('sign up, notes of my own through SQL, sign out, sign in', async ({ page }) => {
  const email = await signUp(page);
  await addNote(page, 'Follow Better Auth');
  await expect(page.getByTestId('notes').getByRole('listitem')).toHaveText(['Follow Better Auth']);

  await signOut(page);
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Log in' })).toBeVisible();
  await signIn(page, email);
  await expect(page.getByTestId('notes').getByRole('listitem')).toHaveText(['Follow Better Auth']);

  // Someone else has none.
  await signOut(page);
  await signUp(page);
  await expect(page.getByTestId('notes').getByRole('listitem')).toHaveCount(0);
});

test('a note added while the list is still loading is in it', async ({ page }) => {
  let [listRead, noteSaved] = [() => {}, () => {}];
  const read = new Promise<void>((resolve) => (listRead = resolve));
  const saved = new Promise<void>((resolve) => (noteSaved = resolve));
  // The first list, read before the note, arrives after it.
  await page.route('**/api/rpc/my_notes', async (route) => {
    const response = await route.fetch();
    listRead();
    await saved;
    await route.fulfill({ response });
  }, { times: 1 });
  await signUp(page);
  await read;

  const added = page.waitForResponse('**/api/rpc/add_note');
  await page.getByLabel('New note').fill('Quick');
  await button(page, 'Add').click();
  await (await added).finished();
  noteSaved();
  await expect(page.getByTestId('notes').getByRole('listitem')).toHaveText(['Quick']);
});

test('a wrong password', async ({ page }) => {
  const email = await signUp(page);
  await signOut(page);
  await signIn(page, email, 'not-the-password');
  await expect(page.getByText('Invalid email or password')).toBeVisible();
});

/** On the page of a reset link: a new password, which logs in. */
async function chooseNewPassword(page: Page, email: string): Promise<void> {
  await expect(page).toHaveURL(/\/auth\/reset-password\?token=/);
  await field(page, 'Password').fill(NEW_PASSWORD);
  await button(page, 'Reset Password').click();
  await expect(page).toHaveURL(/\/auth\/sign-in/);
  await signIn(page, email, NEW_PASSWORD);
  await expect(page.getByTestId('current-user')).toHaveText(email);
}

test('a forgotten password: the link of the email, a new one', async ({ page }) => {
  test.skip(!mailpitUrl, 'needs Mailpit: set E2E_MAILPIT_URL');
  const email = await signUp(page);
  await signOut(page);
  await page.goto('/auth/forgot-password');
  await field(page, 'Email').fill(email);
  await button(page, 'Send reset link').click();
  await page.goto(await emailLink(email, 'Reset your password', 2));
  await chooseNewPassword(page, email);
});

test("a reset link to the backend's default page, /reset-password", async ({ page, request }) => {
  test.skip(!mailpitUrl, 'needs Mailpit: set E2E_MAILPIT_URL');
  const email = await signUp(page);
  await signOut(page);
  // Better Auth UI's form names its own page; a link asked without one goes there (docs/auth/authentication.md).
  // Not with the page's cookies: Better Auth refuses those without an `Origin`, which only a browser sends.
  const asked = await request.post('/api/auth/request-password-reset', { data: { email } });
  expect(asked.status()).toBe(200);
  await page.goto(await emailLink(email, 'Reset your password', 2));
  await chooseNewPassword(page, email);
});

test('the link of the verification email confirms the address', async ({ page }) => {
  test.skip(!mailpitUrl, 'needs Mailpit: set E2E_MAILPIT_URL');
  const email = await signUp(page);
  await page.goto(await emailLink(email, 'Confirm your email address'));
  await expect(page).toHaveURL('http://localhost:10600/');
  const session = await page.evaluate(async () =>
    (await fetch('/api/auth/get-session')).json(),
  );
  expect(session.user).toMatchObject({ email, emailVerified: true });
});

/** Types the code, which the page sends by itself. Again if it was dropped: typed the very moment the field appears. */
async function enterCode(where: Page | Locator, code: string, done: Locator): Promise<void> {
  await expect(async () => {
    if (!(await done.isVisible())) await where.getByRole('textbox', { name: 'Authenticator code' }).fill(code);
    await expect(done).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
}

test('two-factor: turned on in the settings, asked at the next login', async ({ page }) => {
  test.skip(!mailpitUrl, 'needs Mailpit: set E2E_MAILPIT_URL');
  const email = await signUp(page);
  // Turning it on needs a confirmed address.
  await page.goto(await emailLink(email, 'Confirm your email address'));
  await expect(page).toHaveURL('http://localhost:10600/');
  await page.goto('/settings/security');
  // Twice on the page: the section's, and in its empty list.
  await button(page, 'Enable two-factor').first().click();
  const dialog = page.getByRole('alertdialog', { name: 'Two-Factor Authentication', exact: true });
  const enabled = page.waitForResponse((r) => r.url().endsWith('/api/auth/two-factor/enable'));
  await dialog.getByRole('textbox', { name: 'Password' }).fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Enable two-factor' }).click();
  const { totpURI } = (await (await enabled).json()) as { totpURI: string };
  const secret = new URL(totpURI).searchParams.get('secret')!;
  await enterCode(dialog, totp(secret), page.getByText('Two-factor authentication is on').first());
  await dialog.getByRole('button', { name: 'Done' }).click();

  await signOut(page);
  await signIn(page, email);
  await expect(page).toHaveURL(/\/auth\/two-factor/);
  // The next code: Better Auth takes one 30-second step either way, and each only once.
  await enterCode(page, totp(secret, 1), page.getByTestId('current-user').getByText(email));
});

test('the settings: a new password, which logs the other devices out', async ({ page, browser }) => {
  const email = await signUp(page);
  const phone = await (await browser.newContext()).newPage();
  await signIn(phone, email);
  await expect(phone.getByTestId('current-user')).toHaveText(email);

  await page.goto('/settings/security');
  await field(page, 'Current password').fill(PASSWORD);
  await field(page, 'New password').fill(NEW_PASSWORD);
  await button(page, 'Update password').click();
  await expect(async () => {
    await phone.goto('/');
    await expect(phone.getByRole('link', { name: 'Log in' })).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  await signIn(phone, email, NEW_PASSWORD);
  await expect(phone.getByTestId('current-user')).toHaveText(email);
  await phone.context().close();
});
