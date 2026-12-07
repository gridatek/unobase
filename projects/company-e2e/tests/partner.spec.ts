import { expect, type Page, test } from '@playwright/test';

import { ACCOUNTS, ADMIN, PARTNER, PASSWORD, shopLogin, uniqueEmail } from './apps';

/**
 * Logs in to the partner. The login server's form when not logged in there; then its consent page, unless the user
 * allowed the partner before: `allow` answers it (true or false), or the test checks it isn't shown (null).
 */
async function partnerLogin(page: Page, email: string, options: { signup?: boolean; allow?: boolean | null } = {}) {
  await page.goto(PARTNER);
  await page.getByTestId('login').click();
  const consent = page.getByTestId('consent');
  const loggedIn = page.getByTestId('current-user');
  const form = page.getByTestId('login-request');
  await expect(form.or(consent).or(loggedIn)).toBeVisible();
  if (await form.isVisible()) {
    await expect(form).toContainText('partner');
    await page.getByTestId('email').fill(email);
    await page.getByTestId('password').fill(PASSWORD);
    await page.getByTestId(options.signup ? 'signup' : 'login').click();
    await expect(consent.or(loggedIn)).toBeVisible();
  }
  if (options.allow === null || options.allow === undefined) {
    await expect(loggedIn).toContainText(email);
    return;
  }
  await expect(consent).toContainText('Partner Rewards wants to use your company account');
  await page.getByTestId(options.allow ? 'consent-allow' : 'consent-deny').click();
  await expect(page).toHaveURL(new RegExp(`^${PARTNER}/`));
}

test("an app of another company asks first: refused, allowed, then remembered; it gets the address, not the company's roles", async ({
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
  await expect(page.getByTestId('roles')).toHaveText('none');
  await page.getByTestId('new-wish').fill('A bicycle');
  await page.getByTestId('add-wish').click();
  await expect(page.getByTestId('wish')).toHaveText(['A bicycle']);

  // Logging out of the partner logs out of the login server too; logging in again doesn't ask again.
  await page.getByTestId('logout').click();
  await expect(page.getByTestId('login')).toBeVisible();
  await partnerLogin(page, email, { allow: null });
  await expect(page.getByTestId('wish')).toHaveText(['A bicycle']);
});

test("the company's admin, an admin in the shop, has no roles at the partner: roles are given per app", async ({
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
  await expect(page.getByTestId('roles')).toHaveText('none');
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
