import { type Browser, expect, type Page, test } from '@playwright/test';

import {
  ACCOUNTS,
  ADMIN,
  HELPDESK_DASHBOARD,
  PASSWORD,
  SHOP_DASHBOARD,
  shopLogin,
  uniqueEmail,
} from './apps';

/** The dashboards of the shop and the helpdesk (projects/dashboard): their admins log in on the login server too. */

const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true });
const menu = (page: Page) => page.getByRole('navigation', { name: 'Main' }).getByRole('link');
const notAdmin = (page: Page, email: string) => heading(page, `${email} isn't an admin of local`);

/** The login server's page, where a dashboard sent the user. */
async function logIn(page: Page, email: string, signup = false): Promise<void> {
  await expect(page.getByTestId('login-request')).toBeVisible();
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId(signup ? 'signup' : 'login').click();
}

async function open(page: Page, name: string): Promise<void> {
  await menu(page).filter({ hasText: name }).click();
  await expect(heading(page, name)).toBeVisible();
}

const newPage = async (browser: Browser) => (await browser.newContext()).newPage();

// What a page still asks for when its test ends is answered first.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'wait' }));

test("one login: from the shop to its dashboard, then to the helpdesk's, nothing asked", async ({ page }) => {
  await shopLogin(page, ADMIN);
  for (const [dashboard, project] of [[SHOP_DASHBOARD, 'Shop'], [HELPDESK_DASHBOARD, 'Helpdesk']] as const) {
    await page.goto(dashboard);
    await expect(heading(page, 'Overview')).toBeVisible();
    await expect(page).toHaveURL(`${dashboard}/`);
    await expect(page.getByTestId('current-user')).toHaveText(ADMIN);
    await expect(page.getByRole('complementary').getByText(project, { exact: true })).toBeVisible();
    // Their account is the login server's: no page for it here.
    await expect(menu(page)).toHaveText(['Overview', 'Users', 'Jobs', 'Emails', 'Files', 'Tables']);
  }
});

test('not logged in: the login server first, then the page asked; logging out is out of every app', async ({ page }) => {
  await page.goto(`${SHOP_DASHBOARD}/jobs?status=failed`);
  await expect(page.getByTestId('login-request')).toContainText('shop');
  await logIn(page, ADMIN);
  await expect(heading(page, 'Jobs')).toBeVisible();
  await expect(page).toHaveURL(`${SHOP_DASHBOARD}/jobs?status=failed`);

  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page.getByTestId('login-request')).toBeVisible();
  await page.goto(ACCOUNTS);
  await expect(page.getByTestId('email')).toBeVisible();
});

test('logged out on the login server: the dashboard asks for a login at the next click', async ({ context }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(SHOP_DASHBOARD);
  await logIn(dashboard, ADMIN);
  await expect(heading(dashboard, 'Overview')).toBeVisible();
  const accounts = await context.newPage();
  await accounts.goto(ACCOUNTS);
  await accounts.getByTestId('logout').click();
  await expect(accounts.getByTestId('email')).toBeVisible();

  await menu(dashboard).filter({ hasText: 'Files' }).click();
  await logIn(dashboard, ADMIN);
  await expect(heading(dashboard, 'Files')).toBeVisible();
});

test("a customer is no admin; an admin makes them one, of this app only; they leave", async ({ page, browser }) => {
  const email = uniqueEmail();
  const customer = await newPage(browser);
  await customer.goto(SHOP_DASHBOARD);
  await logIn(customer, email, true);
  await expect(notAdmin(customer, email)).toBeVisible();
  await expect(menu(customer)).toHaveCount(0);

  await page.goto(SHOP_DASHBOARD);
  await logIn(page, ADMIN);
  await open(page, 'Users');
  await page.getByLabel('Search').fill(email);
  const row = page.getByRole('row').filter({ hasText: '@' });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(email);
  await page.getByRole('switch', { name: `Admin: ${email}` }).click();
  await expect(row).toContainText('admin, user');

  await customer.reload();
  await expect(heading(customer, 'Overview')).toBeVisible();
  // The tables are a right of their own.
  await expect(menu(customer)).toHaveText(['Overview', 'Users', 'Jobs', 'Emails', 'Files']);
  await customer.goto(HELPDESK_DASHBOARD);
  await expect(notAdmin(customer, email)).toBeVisible();

  await customer.goto(`${SHOP_DASHBOARD}/users`);
  await customer.getByLabel('Search').fill(email);
  const mine = customer.getByRole('switch', { name: `Admin: ${email}` });
  await mine.click();
  await customer.getByRole('button', { name: 'Cancel' }).click();
  await expect(mine).toBeChecked();
  await mine.click();
  await customer.getByRole('button', { name: 'Leave the admins' }).click();
  await expect(notAdmin(customer, email)).toBeVisible();
});

test("a table as one of the shop's customers", async ({ page, browser }) => {
  const email = uniqueEmail();
  const customer = await newPage(browser);
  await shopLogin(customer, email, true);
  await customer.getByTestId('product-Notebook').getByTestId('order').click();
  await expect(customer.getByTestId('notice')).toContainText('Ordered: Notebook');

  await page.goto(`${SHOP_DASHBOARD}/tables/public.orders?as=${email}`);
  await logIn(page, ADMIN);
  await expect(page.getByLabel('Their email')).toHaveValue(email);
  await expect(page.getByRole('row')).toHaveCount(2);
});

test("a login that didn't work is said, and tried again only when asked", async ({ page }) => {
  let asked = 0;
  page.on('request', (request) => (asked += Number(request.url().includes('/oauth2/authorize?'))));
  const headers = { 'Access-Control-Allow-Origin': '*' };
  // The login server refuses the code; then the shop's backend doesn't answer, and then doesn't take the token.
  const refusal = { error: 'invalid_grant', error_description: 'This code is over' };
  await page.route('**/oauth2/token', (route) => route.fulfill({ status: 400, headers, json: refusal }), { times: 1 });
  await page.goto(SHOP_DASHBOARD);
  await logIn(page, ADMIN);
  await expect(page.getByRole('alert')).toHaveText('This code is over');
  const before = asked;

  await page.route('**/api/auth/get-session', (route) => route.abort());
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('alert')).toHaveText('No connection to the server. Try again.');
  await page.unroute('**/api/auth/get-session');
  await page.route('**/api/auth/get-session', (route) => route.fulfill({ headers, json: null }));
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('alert')).toHaveText("The backend doesn't accept this login.");
  expect(asked).toBe(before + 2);

  await page.unroute('**/api/auth/get-session');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(heading(page, 'Overview')).toBeVisible();
});
