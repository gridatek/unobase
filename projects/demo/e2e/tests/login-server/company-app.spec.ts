import { expect, test } from '@playwright/test';
import { PASSWORD, uniqueEmail } from '../helpers';

/**
 * The login server (docs/login-server.md): the demo (UB_AUTH_LOGIN_SERVER=true) signs tokens for a second app of the
 * company (E2E_SECOND_APP_URL), whose backend runs in external mode on its own database. Run with
 * E2E_AUTH_MODE=login-server against the stack started with --profile company-app (CI's "login server" job).
 */
const secondApp = process.env['E2E_SECOND_APP_URL'] ?? 'http://localhost:10108';

test("the second app logs in on the demo's login page; its API, roles and live channels with the token", async ({
  page,
}) => {
  await page.goto(secondApp);
  await page.getByTestId('external-login').click();
  // The demo's login page, opened by the second app.
  await expect(page.getByTestId('login-request')).toContainText('demo-two');
  // The local seed's admin (db/seeds/local/R__4_010_admin.sql): the role comes in the token.
  await page.getByTestId('email').fill('admin@demo.localhost');
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('login').click();

  await expect(page).toHaveURL(new RegExp(`^${secondApp}/`));
  await expect(page.getByTestId('current-user')).toContainText('admin@demo.localhost');
  await expect(page.getByTestId('admin')).toBeVisible();
  const name = `Company ${Date.now()}`;
  await page.getByTestId('project-name').fill(name);
  await page.getByTestId('create-project').click();
  await expect(page.getByTestId('projects')).toContainText(name);
  await expect(page.getByTestId('lobby-here')).toContainText('admin@demo.localhost');
  await page.reload();
  await expect(page.getByTestId('current-user')).toContainText('admin@demo.localhost');

  // The login server itself: logged in too, with its own session.
  await page.goto('/');
  await expect(page.getByTestId('current-user')).toContainText('admin@demo.localhost');
});

test('signing up on the login page, for the second app: back in it, without the admin role', async ({ page }) => {
  const email = uniqueEmail();
  await page.goto(secondApp);
  await page.getByTestId('external-login').click();
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('signup').click();
  await expect(page.getByTestId('current-user')).toContainText(email);
  await expect(page).toHaveURL(new RegExp(`^${secondApp}/`));
  await expect(page.getByTestId('projects')).toBeVisible();
  await expect(page.getByTestId('admin')).toHaveCount(0);
});

test('single sign-on from the login server; logging out of the second app logs out of both', async ({ page }) => {
  const email = uniqueEmail();
  await page.goto('/');
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('signup').click();
  await expect(page.getByTestId('current-user')).toContainText(email);

  // Already logged in at the login server: straight back, no form.
  await page.goto(secondApp);
  await page.getByTestId('external-login').click();
  await expect(page.getByTestId('current-user')).toContainText(email);

  await page.getByTestId('logout').click();
  await expect(page.getByTestId('external-login')).toBeVisible();
  await page.goto('/');
  await expect(page.getByTestId('email')).toBeVisible();
  await expect(page.getByTestId('current-user')).toHaveCount(0);
});
