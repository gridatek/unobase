import { randomUUID } from 'node:crypto';

import { expect, type Locator, type Page, test } from '@playwright/test';

import { inbox, mailpitUrl } from '../../../demo/e2e/tests/mailpit';
import { totp } from '../../../demo/e2e/tests/totp';

/** Better Auth UI's own screens, unchanged, on an Unobase backend (docs/auth/better-auth.md). */
const PASSWORD = 'correct-horse-battery';
const NEW_PASSWORD = 'another-horse-battery';
const uniqueEmail = () => `react-${randomUUID()}@example.com`;

const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function signUp(page: Page): Promise<string> {
  const email = uniqueEmail();
  await page.goto('/auth/sign-up');
  await field(page, 'Name').fill('Ada Lovelace');
  await field(page, 'Email').fill(email);
  await field(page, 'Password').fill(PASSWORD);
  await button(page, 'Sign Up').click();
  await expect(page.getByTestId('current-user')).toHaveText(email);
  return email;
}

async function signIn(page: Page, email: string, password = PASSWORD): Promise<void> {
  await page.goto('/auth/sign-in');
  await field(page, 'Email').fill(email);
  await field(page, 'Password').fill(password);
  await button(page, 'Sign In').click();
}

async function signOut(page: Page): Promise<void> {
  await page.goto('/auth/sign-out');
  await expect(page).toHaveURL(/\/auth\/sign-in/);
}

test('sign up, notes of my own through SQL, sign out, sign in', async ({ page }) => {
  const email = await signUp(page);
  await page.getByLabel('New note').fill('Follow Better Auth');
  await button(page, 'Add').click();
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

test('a wrong password', async ({ page }) => {
  const email = await signUp(page);
  await signOut(page);
  await signIn(page, email, 'not-the-password');
  await expect(page.getByText('Invalid email or password')).toBeVisible();
});

test('a forgotten password: the link of the email, a new one', async ({ page }) => {
  test.skip(!mailpitUrl, 'needs Mailpit: set E2E_MAILPIT_URL');
  const email = await signUp(page);
  await signOut(page);
  await page.goto('/auth/forgot-password');
  await field(page, 'Email').fill(email);
  await button(page, 'Send reset link').click();
  await expect.poll(async () => (await inbox(email)).map((e) => e.subject)).toContain('Reset your password');
  const { text } = (await inbox(email)).find((e) => e.subject === 'Reset your password')!;
  await page.goto(/https?:\/\/\S+/.exec(text)![0]);
  await expect(page).toHaveURL(/\/auth\/reset-password\?token=/);
  await field(page, 'Password').fill(NEW_PASSWORD);
  await button(page, 'Reset Password').click();
  await expect(page).toHaveURL(/\/auth\/sign-in/);
  await signIn(page, email, NEW_PASSWORD);
  await expect(page.getByTestId('current-user')).toHaveText(email);
});

test('the link of the verification email confirms the address', async ({ page }) => {
  test.skip(!mailpitUrl, 'needs Mailpit: set E2E_MAILPIT_URL');
  const email = await signUp(page);
  const { text } = (await inbox(email)).find((e) => e.subject === 'Confirm your email address')!;
  await page.goto(/https?:\/\/\S+/.exec(text)![0]);
  await expect(page).toHaveURL('http://localhost:10600/');
  const session = await page.evaluate(async () =>
    (await fetch('http://localhost:10601/auth/get-session', { credentials: 'include' })).json(),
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
  const email = await signUp(page);
  await page.goto('/settings/security');
  // Twice on the page: the section's, and in its empty list.
  await button(page, 'Enable two-factor').first().click();
  const dialog = page.getByRole('alertdialog', { name: 'Two-Factor Authentication', exact: true });
  const enabled = page.waitForResponse((r) => r.url().endsWith('/auth/two-factor/enable'));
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
  await expect.poll(async () => {
    await phone.goto('/');
    return phone.getByRole('link', { name: 'Log in' }).isVisible();
  }).toBe(true);
  await signIn(phone, email, NEW_PASSWORD);
  await expect(phone.getByTestId('current-user')).toHaveText(email);
  await phone.context().close();
});
