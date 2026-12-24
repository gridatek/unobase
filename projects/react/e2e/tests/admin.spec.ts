import { expect, type Page, test } from '@playwright/test';

import { addNote, signIn, signUp } from './pages';

/** Better Auth UI's own admin page, unchanged, on an Unobase backend (docs/features/admin.md, "The users"). */

/** The local seed's admin, with this user's details open. */
async function open(page: Page, email: string) {
  await signIn(page, 'admin@react.localhost');
  await page.getByRole('link', { name: 'Users' }).click();
  await expect(page).toHaveURL(/\/admin\/users$/);
  await page.getByRole('searchbox').fill(email);
  const row = page.getByRole('row').filter({ hasText: email });
  await expect(row).toContainText('user');
  await row.click();
  return page.getByRole('dialog');
}

test('the page is for admins only', async ({ page }) => {
  await signUp(page);
  await expect(page.getByRole('link', { name: 'Users' })).toHaveCount(0);
  await page.goto('/admin/users');
  await expect(page.getByText('You do not have permission to manage users.')).toBeVisible();
});

test('banned, and back; a role', async ({ page, browser }) => {
  const phone = await (await browser.newContext()).newPage();
  const email = await signUp(phone);
  const user = await open(page, email);
  await user.getByRole('button', { name: 'Ban user' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Ban user' });
  await confirm.getByLabel('Ban reason').fill('Spam');
  await confirm.getByRole('button', { name: 'Ban user' }).click();
  await expect(user.getByText('Spam')).toBeVisible();

  await phone.goto('/');
  await expect(phone.getByRole('link', { name: 'Log in' })).toBeVisible();
  await signIn(phone, email);
  await expect(phone.getByText(/You have been banned/)).toBeVisible();

  await user.getByRole('button', { name: 'Unban user' }).click();
  await expect(user.getByRole('button', { name: 'Ban user' })).toBeVisible();
  await signIn(phone, email);
  await expect(phone.getByTestId('current-user')).toHaveText(email);

  await user.getByRole('button', { name: /Role$/ }).click();
  await page.getByRole('option', { name: 'admin' }).click();
  await page.keyboard.press('Escape');
  await user.getByRole('button', { name: 'Save changes' }).click();
  await expect(user).toHaveCount(0);
  await phone.goto('/');
  await expect(phone.getByRole('link', { name: 'Users' })).toBeVisible();
  await phone.context().close();
});

test('acting as a user: their notes, by their own SQL functions; then back', async ({ page, browser }) => {
  const phone = await (await browser.newContext()).newPage();
  const email = await signUp(phone);
  await addNote(phone, 'Only mine');
  const user = await open(page, email);
  await user.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Impersonate user' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Impersonate user' }).click();
  await expect(page.getByTestId('current-user')).toHaveText(email);
  await expect(page.getByTestId('notes').getByRole('listitem')).toHaveText(['Only mine']);

  await page.locator('header').getByRole('button', { name: email }).click();
  await page.getByRole('menuitem', { name: 'Stop impersonating' }).click();
  await expect(page.getByTestId('current-user')).toHaveText('admin@react.localhost');
  await phone.context().close();
});

test('deleted: they can no longer log in', async ({ page, browser }) => {
  const phone = await (await browser.newContext()).newPage();
  const email = await signUp(phone);
  const user = await open(page, email);
  await user.getByRole('button', { name: 'Delete user' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete user' }).click();
  await expect(page.getByText('0-0 of 0')).toBeVisible();
  await signIn(phone, email);
  await expect(phone.getByText('Invalid email or password')).toBeVisible();
  await phone.context().close();
});
