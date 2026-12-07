import { expect, test } from '@playwright/test';

import { ACCOUNTS, ADMIN, PASSWORD, shopLogin, uniqueEmail } from './apps';

test("the company's admin makes a user an admin of the shop, on the login server's page", async ({ browser }) => {
  const email = uniqueEmail();
  const user = await (await browser.newContext()).newPage();
  await shopLogin(user, email, true);
  await expect(user.getByTestId('admin')).toHaveCount(0);

  const admin = await (await browser.newContext()).newPage();
  await admin.goto(ACCOUNTS);
  await admin.getByTestId('email').fill(ADMIN);
  await admin.getByTestId('password').fill(PASSWORD);
  await admin.getByTestId('login').click();
  await admin.getByTestId('user-search').fill(email);
  await admin.getByTestId('find-users').click();
  const role = admin.getByTestId(`user-${email}`).getByTestId('role-shop-admin');
  await expect(role).not.toBeChecked();
  await role.check();
  await expect(role).toBeChecked();

  // The role reaches the shop with its next token: logging in again.
  await user.getByTestId('logout').click();
  await expect(user.getByTestId('login')).toBeVisible();
  await shopLogin(user, email);
  await expect(user.getByTestId('admin')).toBeVisible();
});

test('logging out on the login server logs the user out of the shop at once (back-channel logout)', async ({
  context,
}) => {
  const email = uniqueEmail();
  const shop = await context.newPage();
  await shopLogin(shop, email, true);

  // Another tab, same browser: the login server's page, logged in by the shop's login.
  const accounts = await context.newPage();
  await accounts.goto(ACCOUNTS);
  await expect(accounts.getByTestId('current-user')).toContainText(email);
  await accounts.getByTestId('logout').click();
  await expect(accounts.getByTestId('email')).toBeVisible();

  // The shop's access token is still minutes from expiring, but its backend was told: refused at once.
  await shop.getByTestId('product-Coffee mug').getByTestId('order').click();
  await expect(shop.getByTestId('error')).toHaveText('You were logged out.');
  await expect(shop.getByTestId('login')).toBeVisible();
});

test('signing up on the login page directly: the account page, with no apps of other companies', async ({ page }) => {
  await page.goto(ACCOUNTS);
  const email = uniqueEmail();
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('signup').click();
  await expect(page.getByTestId('current-user')).toContainText(email);
  await expect(page.getByTestId('no-consents')).toBeVisible();
  // Not an admin of the login server.
  await expect(page.getByTestId('admin')).toHaveCount(0);
});
