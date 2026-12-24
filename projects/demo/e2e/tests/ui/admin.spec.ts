import { expect, type Page, test } from '@playwright/test';
import { baseURL, PASSWORD, signup, uniqueEmail } from '../helpers';

/** The framework's admin page (docs/features/admin.md), as the demo's backend serves it. */
const ADMIN = `${process.env['E2E_BACKEND_URL'] || new URL(baseURL()).origin}/admin/`;

/** Logged in as the local seed's admin, on the page of a user, their actions open. */
async function manage(page: Page, email: string) {
  await page.goto(`${ADMIN}users`);
  // In dev mode, the page is open without a login: the button asks for one.
  const open = page.locator('header').getByRole('button', { name: 'Log in' });
  const address = page.getByLabel('Email');
  await expect(open.or(address)).toBeVisible();
  if (await open.isVisible()) await open.click();
  await address.fill('admin@demo.localhost');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.locator('form.login').getByRole('button', { name: 'Log in' }).click();
  await page.getByRole('link', { name: 'Users' }).click();
  await page.getByPlaceholder('Search by address or name').fill(email);
  await expect(page.locator('tbody > tr.user')).toHaveCount(1);
  await page.getByRole('button', { name: 'Manage' }).click();
  return page.locator('app-user-actions');
}

test('a user: banned, back, a new password, then deleted', async ({ page }) => {
  const user = await signup();
  const signedIn = async () => (await (await user.api.get('/api/auth/get-session')).json()) !== null;
  const actions = await manage(page, user.email);
  await expect(actions.getByRole('button', { name: 'End', exact: true })).toHaveCount(1);
  expect(await signedIn()).toBe(true);

  await actions.getByPlaceholder('Why').fill('Spam');
  await actions.getByRole('button', { name: 'Ban' }).click();
  await expect(actions).toContainText('Banned until an admin lifts it: Spam');
  await expect(actions.getByRole('button', { name: 'End', exact: true })).toHaveCount(0);
  expect(await signedIn()).toBe(false);
  await actions.getByRole('button', { name: 'Lift the ban' }).click();
  await expect(actions.getByRole('button', { name: 'Ban' })).toBeVisible();

  await actions.getByPlaceholder('New password').fill('another-horse-battery');
  await actions.getByRole('button', { name: 'Set the password' }).click();
  await expect(page.getByText(`${user.email} has a new password`)).toBeVisible();

  page.once('dialog', (dialog) => dialog.accept());
  await actions.getByRole('button', { name: 'Delete the account' }).click();
  await expect(page.getByText('No users.')).toBeVisible();
});

test('a new user, then acting as them, and back', async ({ page }) => {
  const seen = await signup();
  await manage(page, seen.email);
  const email = uniqueEmail();
  await page.getByRole('button', { name: 'New user' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Create' }).click();
  await page.getByPlaceholder('Search by address or name').fill(email);
  await expect(page.locator('tbody > tr.user')).toContainText(email);

  await page.getByRole('button', { name: 'Manage' }).click();
  await page.getByRole('button', { name: 'Act as this user' }).click();
  await expect(page.getByText(`You are ${email} here`)).toBeVisible();
  await page.getByRole('button', { name: 'Back to my account' }).click();
  await expect(page.getByRole('link', { name: 'Users' })).toBeVisible();
});
