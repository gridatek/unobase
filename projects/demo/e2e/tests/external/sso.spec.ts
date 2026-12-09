import { type Page, expect, test } from '@playwright/test';
import { KEYCLOAK_PASSWORD, keycloakUser } from '../keycloak';

/**
 * External mode (docs/auth/external-auth.md): the demo with Keycloak as its login server, and a second app (the same
 * frontend with Keycloak's client demo-two, E2E_SECOND_APP_URL). Run with E2E_AUTH_MODE=external against the stack
 * started that way (CI's "external mode" job).
 */
const secondApp = process.env['E2E_SECOND_APP_URL'] ?? 'http://localhost:10108';

/** Through Keycloak's login page, back in the app logged in. */
async function login(page: Page, username: string, password: string): Promise<void> {
  await page.getByTestId('external-login').click();
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(password);
  await page.locator('#kc-login').click();
}

test('log in through Keycloak; the API, roles and live channels with its token', async ({ page }) => {
  await page.goto('/');
  await login(page, 'alice', 'alice-password');
  await expect(page.getByTestId('current-user')).toContainText('alice@demo.localhost');
  // The admin role, from the token (realm_access.roles): admin_overview answers.
  await expect(page.getByTestId('admin')).toBeVisible();

  // RPC with the access token.
  const name = `External ${Date.now()}`;
  await page.getByTestId('project-name').fill(name);
  await page.getByTestId('create-project').click();
  await expect(page.getByTestId('projects')).toContainText(name);
  // The lobby (WebSocket, logged in with the token): alice is here.
  await expect(page.getByTestId('lobby-here')).toContainText('alice@demo.localhost');

  // Still logged in after a reload: the tab keeps the token.
  await page.reload();
  await expect(page.getByTestId('current-user')).toContainText('alice@demo.localhost');
});

test('a user without the role: no admin section', async ({ page }) => {
  await page.goto('/');
  await login(page, 'bob', 'bob-password');
  await expect(page.getByTestId('current-user')).toContainText('bob@demo.localhost');
  await expect(page.getByTestId('projects')).toBeVisible();
  await expect(page.getByTestId('admin')).toHaveCount(0);
});

test('single sign-on: logged in to one app, logged in to the other; logging out of one logs out of both', async ({
  page,
}) => {
  const { email } = await keycloakUser();
  await page.goto('/');
  await login(page, email, KEYCLOAK_PASSWORD);
  await expect(page.getByTestId('current-user')).toContainText(email);

  // The second app: Keycloak knows the user already and sends the browser straight back.
  const other = await page.context().newPage();
  await other.goto(secondApp);
  await other.getByTestId('external-login').click();
  await expect(other.getByTestId('current-user')).toContainText(email);
  await expect(other.locator('#username')).toHaveCount(0);

  // Out of the first app: Keycloak's session ends, so the second app's next check finds no session.
  await page.getByTestId('logout').click();
  await expect(page.getByTestId('external-login')).toBeVisible();
  await other.reload();
  await expect(other.getByTestId('external-login')).toBeVisible();
});
