import { expect, test } from '@playwright/test';

import { button, field, newUsername, signIn, signOut, signUp } from './pages';

/** Better Auth's username plugin given to auth(), with Better Auth UI's own screens for it (docs/auth/plugins.md). */
test('a username chosen at sign-up logs in, in any case; the email still does', async ({ page }) => {
  const username = newUsername();
  const email = await signUp(page, { username });
  for (const name of [username, username.toUpperCase(), email]) {
    await signOut(page);
    await signIn(page, name);
    await expect(page.getByTestId('current-user')).toHaveText(email);
  }
  await signOut(page);
  await signIn(page, username, 'not-the-password');
  await expect(page.getByText('Invalid username or password')).toBeVisible();
});

test("someone else's username is refused, in any case", async ({ page }) => {
  const username = newUsername();
  await signUp(page, { username });
  await signOut(page);
  await page.goto('/auth/sign-up');
  await field(page, 'Name').fill('Grace Hopper');
  await field(page, 'Username').fill(username.toUpperCase());
  await field(page, 'Email').fill(`${newUsername()}@example.com`);
  await field(page, 'Password').fill('correct-horse-battery');
  await button(page, 'Sign Up').click();
  await expect(page.getByText('Username is already taken. Please try another.')).toBeVisible();
});

test('another username, in the settings: it logs in, the old one no longer does', async ({ page }) => {
  const [username, another] = [newUsername(), newUsername()];
  const email = await signUp(page, { username });
  await page.goto('/settings/account');
  await expect(field(page, 'Username')).toHaveValue(username);
  await field(page, 'Username').fill(another);
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/auth/update-user'));
  await button(page, 'Save changes').click();
  expect((await saved).status()).toBe(200);
  await signOut(page);
  await signIn(page, username);
  await expect(page.getByText('Invalid username or password')).toBeVisible();
  await signIn(page, another);
  await expect(page.getByTestId('current-user')).toHaveText(email);
});
