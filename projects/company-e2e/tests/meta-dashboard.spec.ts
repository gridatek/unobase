import { expect, type Page, test } from '@playwright/test';

import {
  ACCOUNTS,
  ADMIN,
  heading,
  HELPDESK_DASHBOARD,
  logIn,
  META_DASHBOARD,
  SHOP_ADMIN,
  SHOP_DASHBOARD,
  uniqueEmail,
} from './apps';

/** The company's dashboards on one page (projects/meta-dashboard): those that the user may open, with one login. */

const projects = (page: Page) => page.getByRole('heading', { level: 2 });
const project = (page: Page, name: string) => page.getByRole('listitem').filter({ has: heading(page, name) });
const link = (page: Page, name: string, environment: string) =>
  page.getByRole('link', { name: `${name} ${environment}`, exact: true });

// What a page still asks for when its test ends is answered first.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'wait' }));

test('one login: an admin of all the projects opens each dashboard, nothing asked', async ({ page }) => {
  await page.goto(META_DASHBOARD);
  await expect(page.getByTestId('login-request')).toContainText('meta-dashboard');
  await logIn(page, ADMIN);
  await expect(heading(page, 'My projects')).toBeVisible();
  await expect(page.getByTestId('current-user')).toHaveText(ADMIN);
  // The dashboards' look, a file of theirs.
  await expect(heading(page, 'My projects')).toHaveCSS('font-family', /Geist/);
  await expect(projects(page)).toHaveText(['Dashboard', 'Helpdesk', 'Shop']);
  await expect(project(page, 'Shop').getByRole('link')).toHaveText(['Shop local', 'Shop staging', 'Shop production']);
  await expect(link(page, 'Shop', 'production')).toHaveAttribute('href', 'https://admin.shop.company.com');
  // Its users are its own, not the company's.
  await expect(project(page, 'Dashboard')).toContainText('Asks for its own login');
  await expect(project(page, 'Shop')).not.toContainText('Asks for its own login');

  for (const [name, dashboard] of [['Shop', SHOP_DASHBOARD], ['Helpdesk', HELPDESK_DASHBOARD]] as const) {
    await page.goto(META_DASHBOARD);
    await link(page, name, 'local').click();
    await expect(heading(page, 'Overview')).toBeVisible();
    await expect(page).toHaveURL(`${dashboard}/`);
  }
});

test("an admin of the shop sees the shop only; the helpdesk's dashboard isn't theirs", async ({ page }) => {
  await page.goto(META_DASHBOARD);
  await logIn(page, SHOP_ADMIN);
  await expect(projects(page)).toHaveText(['Shop']);
  await link(page, 'Shop', 'local').click();
  await expect(heading(page, 'Overview')).toBeVisible();
  await page.goto(HELPDESK_DASHBOARD);
  await expect(heading(page, `${SHOP_ADMIN} isn't an admin of local`)).toBeVisible();
});

test('a login alone gives nothing; logging out is out of every app', async ({ page }) => {
  await page.goto(META_DASHBOARD);
  await logIn(page, uniqueEmail(), true);
  await expect(page.getByText('No projects yet')).toBeVisible();
  await expect(projects(page)).toHaveCount(0);

  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page.getByTestId('login-request')).toBeVisible();
  await page.goto(ACCOUNTS);
  await expect(page.getByTestId('email')).toBeVisible();
});

test("a login or a list that didn't come is said, and tried again only when asked", async ({ page }) => {
  let asked = 0;
  page.on('request', (request) => (asked += Number(request.url().includes('/oauth2/authorize?'))));
  const headers = { 'Access-Control-Allow-Origin': '*' };
  const refusal = { error: 'invalid_grant', error_description: 'This code is over' };
  await page.route('**/oauth2/token', (route) => route.fulfill({ status: 400, headers, json: refusal }), { times: 1 });
  await page.goto(META_DASHBOARD);
  await logIn(page, ADMIN);
  await expect(page.getByRole('alert')).toHaveText('This code is over');
  const before = asked;

  await page.route('**/api/auth/get-session', (route) => route.fulfill({ headers, json: null }));
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('alert')).toHaveText("The backend doesn't accept this login.");
  expect(asked).toBe(before + 1);

  await page.unroute('**/api/auth/get-session');
  await page.route('**/api/rpc/my_projects', (route) => route.abort(), { times: 1 });
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('alert')).toHaveText('No connection to the server. Try again.');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(projects(page)).toHaveCount(3);
});
