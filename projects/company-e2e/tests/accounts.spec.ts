import { expect, test } from '@playwright/test';

import { ACCOUNTS, HELPDESK, PARTNER, PASSWORD, SHOP, shopLogin, uniqueEmail } from './apps';

for (const app of [SHOP, HELPDESK, PARTNER]) {
  test(`an interrupted login from ${app} can be tried again`, async ({ page }) => {
    await page.goto(app);
    await page.route('**/api/auth/config', (route) => route.abort(), { times: 1 });
    await page.getByTestId('login').click();
    await expect(page.getByTestId('error')).not.toBeEmpty();
    await page.getByTestId('login').click();
    await expect(page.getByTestId('login-request')).toBeVisible();
  });
}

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
});
