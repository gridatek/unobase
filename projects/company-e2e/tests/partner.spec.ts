import { expect, test } from '@playwright/test';

import { ACCOUNTS, ADMIN, PARTNER, partnerLogin, shopLogin, uniqueEmail } from './apps';

test("an app of another company asks first: refused, allowed, then remembered; it gets the address, and gives its own role", async ({
  page,
}) => {
  const email = uniqueEmail();
  // Refused: back on the partner, not logged in.
  await partnerLogin(page, email, { signup: true, allow: false });
  await expect(page.getByTestId('error')).toHaveText('You did not allow Partner Rewards to use your company account.');
  await expect(page.getByTestId('login')).toBeVisible();

  // Asked again (still logged in on the login server: no form), allowed.
  await partnerLogin(page, email, { allow: true });
  await expect(page.getByTestId('current-user')).toHaveText(email);
  await expect(page.getByTestId('roles')).toHaveText('user');
  await page.getByTestId('new-wish').fill('A bicycle');
  await page.getByTestId('add-wish').click();
  await expect(page.getByTestId('wish')).toHaveText(['A bicycle']);

  // Logging out of the partner logs out of the login server too; logging in again doesn't ask again.
  await page.getByTestId('logout').click();
  await expect(page.getByTestId('login')).toBeVisible();
  await partnerLogin(page, email, { allow: null });
  await expect(page.getByTestId('wish')).toHaveText(['A bicycle']);
});

test("the company's admin, an admin in the shop, isn't one at the partner: each app gives its own roles", async ({
  page,
}) => {
  await shopLogin(page, ADMIN);
  await expect(page.getByTestId('admin')).toBeVisible();
  // The admin may have allowed the partner in an earlier run: the consent page only if not.
  await page.goto(PARTNER);
  await page.getByTestId('login').click();
  const consent = page.getByTestId('consent');
  await expect(consent.or(page.getByTestId('current-user'))).toBeVisible();
  if (await consent.isVisible()) await page.getByTestId('consent-allow').click();
  await expect(page.getByTestId('current-user')).toHaveText(ADMIN);
  await expect(page.getByTestId('roles')).toHaveText('user');
});

test("taking access back on the login server: only the other companies' apps are listed, and the partner asks again", async ({
  context,
}) => {
  const email = uniqueEmail();
  const shop = await context.newPage();
  await shopLogin(shop, email, true);
  const partner = await context.newPage();
  await partnerLogin(partner, email, { allow: true });
  await expect(partner.getByTestId('current-user')).toHaveText(email);

  // The account page: the partner, and not the shop (the company's own app: the user never chose it).
  const accounts = await context.newPage();
  await accounts.goto(ACCOUNTS);
  await expect(accounts.getByTestId('consents')).toHaveText(/Partner Rewards/);
  await expect(accounts.getByTestId('consents')).not.toHaveText(/Shop/);
  await accounts.getByTestId('withdraw-partner').click();
  await expect(accounts.getByTestId('no-consents')).toBeVisible();

  // A new tab of the partner: logged in on the login server still, but asked again.
  const again = await context.newPage();
  await partnerLogin(again, email, { allow: true });
  await expect(again.getByTestId('current-user')).toHaveText(email);
});
