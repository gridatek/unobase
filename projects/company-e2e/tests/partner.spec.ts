import { expect, type Page, test } from '@playwright/test';

import { ACCOUNTS, ADMIN, PARTNER, PARTNER_ADMIN_USER, partnerLogin, shopLogin, uniqueEmail } from './apps';

/** The partner's admin routes (docs/features/admin.md), called with the token of the user logged in on its page. */
async function adminRoutes(page: Page) {
  const { backendUrl } = (await (await page.request.get(`${PARTNER}/config.json`)).json()) as { backendUrl: string };
  const sent = page.waitForRequest(
    async (request) => request.url().startsWith(`${backendUrl}/api/`) && 'authorization' in (await request.allHeaders()),
  );
  await page.reload();
  const headers = { Authorization: (await (await sent).allHeaders())['authorization']! };
  return {
    get: (path: string) => page.request.get(`${backendUrl}/api/admin/${path}`, { headers }),
    post: (path: string, data: unknown) => page.request.post(`${backendUrl}/api/admin/${path}`, { headers, data }),
  };
}

test('saving a wish keeps the next draft typed while waiting', async ({ page }) => {
  await partnerLogin(page, uniqueEmail(), { signup: true, allow: true });
  const wish = page.getByTestId('new-wish');
  await wish.fill('A bicycle');
  await page.route('**/api/rpc/add_wish', async (route) => {
    await wish.fill('A helmet');
    await route.continue();
  });
  await page.getByTestId('add-wish').click();
  await expect(page.getByTestId('wish')).toHaveText(['A bicycle']);
  await expect(wish).toHaveValue('A helmet');
});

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
  await partnerLogin(page, ADMIN, { allow: 'if-asked' });
  await expect(page.getByTestId('roles')).toHaveText('user');
  expect((await (await adminRoutes(page)).get('overview')).status()).toBe(403);
});

test("the partner's admin gives a user a role: theirs at the partner at once, without logging in again", async ({
  browser,
}) => {
  const email = uniqueEmail();
  const user = await (await browser.newContext()).newPage();
  await partnerLogin(user, email, { signup: true, allow: true });
  await expect(user.getByTestId('roles')).toHaveText('user');

  const page = await (await browser.newContext()).newPage();
  await partnerLogin(page, PARTNER_ADMIN_USER, { allow: 'if-asked' });
  const admin = await adminRoutes(page);
  const [found] = (await (await admin.get(`users?search=${encodeURIComponent(email)}`)).json()) as { id: string }[];
  const given = await admin.post(`users/${found!.id}/roles`, { role: 'moderator', granted: true });
  expect(await given.json()).toEqual({ roles: ['moderator', 'user'] });

  await user.reload();
  await expect(user.getByTestId('roles')).toHaveText('moderator, user');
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
