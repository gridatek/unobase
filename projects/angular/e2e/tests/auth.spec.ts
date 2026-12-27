import { expect, test } from '@playwright/test';

import { emailLink, mailpitUrl } from '../../../demo/e2e/tests/mailpit';
import { addNote, button, field, logIn, logOut, notes, PASSWORD, signUp } from './pages';

const NEW_PASSWORD = 'another-horse-battery';

test('saving a note keeps the next draft typed while waiting', async ({ page }) => {
  await signUp(page);
  const input = field(page, 'New note');
  await page.route('**/api/rpc/add_note', async (route) => {
    await input.fill('Next draft');
    await route.continue();
  });
  await addNote(page, 'First note');
  await expect(input).toHaveValue('Next draft');
});

test('sign up, notes of my own through SQL, log out, log in', async ({ page }) => {
  const email = await signUp(page);
  await addNote(page, 'Follow Better Auth');
  await expect(notes(page)).toHaveText(['Follow Better Auth']);

  await logOut(page);
  await logIn(page, email);
  await expect(notes(page)).toHaveText(['Follow Better Auth']);

  // Someone else has none.
  await logOut(page);
  await signUp(page);
  await expect(page.getByText('No notes yet')).toBeVisible();
});

test('logging out while a list loads: the login, not as a session that ended elsewhere', async ({ page }) => {
  await signUp(page);
  // The unlucky order: the list is refused before the logout is answered, and who is logged in is known last.
  const refused = page.waitForResponse((response) => response.status() === 401);
  let end = () => {};
  const ended = new Promise<void>((resolve) => (end = resolve));
  await page.route('**/api/rpc/**', async (route) => {
    await ended;
    await route.continue();
  });
  await page.route('**/api/auth/sign-out', async (route) => {
    const response = await route.fetch();
    end();
    await refused;
    await route.fulfill({ response });
  });
  await page.route('**/api/auth/get-session', async (route) => {
    await page.waitForURL('**/login');
    await route.continue();
  });
  await page.getByRole('link', { name: 'Files', exact: true }).click();
  await page.getByRole('link', { name: 'Notes', exact: true }).click();

  await logOut(page);
  await page.waitForLoadState('networkidle');
  await expect(page).toHaveURL(/\/login$/);
});

test('logging out without a connection: still logged in, and told so', async ({ page }) => {
  const email = await signUp(page);
  await page.route('**/api/auth/sign-out', (route) => route.abort());
  await button(page, 'Log out').click();
  await expect(page.getByText('No connection to the server. Try again.')).toBeVisible();
  await expect(page.getByTestId('current-user')).toHaveText(email);
  await expect(page).toHaveURL(/:\d+\/$/);

  await page.unroute('**/api/auth/sign-out');
  await logOut(page);
});

test('a page of the app asks for a login, then opens', async ({ page }) => {
  const email = await signUp(page);
  await logOut(page);
  await page.goto('/files');
  await expect(page).toHaveURL(/\/login\?returnTo=%2Ffiles$/);
  await field(page, 'Email').fill(email);
  await field(page, 'Password').fill(PASSWORD);
  await button(page, 'Log in').click();
  await expect(page).toHaveURL(/\/files$/);
});

test('a refused login says why, and can be sent again as it is', async ({ page }) => {
  const email = await signUp(page);
  await logOut(page);
  await logIn(page, email, 'not-the-password');
  await expect(page.getByRole('alert')).toHaveText('Invalid email or password');
  const again = page.waitForResponse('**/api/auth/sign-in/email');
  await button(page, 'Log in').click();
  expect((await again).status()).toBe(401);
});

test('a form checked before it is sent', async ({ page }) => {
  await page.goto('/signup');
  await field(page, 'Email').fill('not an address');
  await field(page, 'Password').fill('short');
  await button(page, 'Sign up').click();
  await expect(page.getByText('Your name is needed')).toBeVisible();
  await expect(page.getByText('This is not an email address')).toBeVisible();
  await expect(page.getByText('8 characters at least')).toBeVisible();
  await expect(page).toHaveURL(/\/signup$/);
});

test('a forgotten password: the link of the email, a new one', async ({ page }) => {
  test.skip(!mailpitUrl, 'needs Mailpit: set E2E_MAILPIT_URL');
  const email = await signUp(page);
  await logOut(page);
  await page.getByRole('link', { name: 'Forgot password?' }).click();
  await field(page, 'Email').fill(email);
  await button(page, 'Send the link').click();
  await expect(page.getByText(`If ${email} has an account`)).toBeVisible();

  await page.goto(await emailLink(email, 'Reset your password', 2));
  await expect(page).toHaveURL(/\/reset-password\?token=/);
  await field(page, 'New password').fill(NEW_PASSWORD);
  await button(page, 'Change the password').click();
  await expect(page).toHaveURL(/\/login$/);
  await logIn(page, email, NEW_PASSWORD);
  await expect(page.getByTestId('current-user')).toHaveText(email);
});
