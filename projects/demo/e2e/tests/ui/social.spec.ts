import { expect, test } from '@playwright/test';
import { PASSWORD, uniqueEmail } from '../helpers';
import { keycloakLogin, keycloakUrl, keycloakUser } from '../keycloak';

/** Login with a provider (docs/auth/social-login.md): Keycloak, as the demo's OpenID Connect provider. */
test.skip(!keycloakUrl, 'needs Keycloak: set E2E_KEYCLOAK_URL');

test('sign up with Keycloak, log out, log in again', async ({ page }) => {
  const { email } = await keycloakUser();
  await page.goto('/');
  await page.getByTestId('provider-oidc').click();
  await keycloakLogin(page, email);

  await expect(page.getByTestId('current-user')).toContainText(email);
  // The provider vouched for the address: no banner.
  await expect(page.getByTestId('unverified')).toBeHidden();
  await expect(page.getByTestId('login-methods')).toHaveText(/Keycloak/);
  await expect(page.getByTestId('login-method-credential')).toHaveCount(0);
  // The only way to log in can't be removed.
  await expect(page.getByTestId('unlink-oidc')).toBeDisabled();

  await page.getByTestId('logout').click();
  await expect(page.getByTestId('provider-oidc')).toBeVisible();
  // Keycloak remembers the user (its own session): back at once, logged in.
  await page.getByTestId('provider-oidc').click();
  await expect(page.getByTestId('current-user')).toContainText(email);
});

test('link Keycloak to a password account, then log in with it', async ({ page }) => {
  const email = uniqueEmail();
  await page.goto('/');
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('signup').click();
  await expect(page.getByTestId('login-method-credential')).toBeVisible();

  await keycloakUser(email);
  await page.getByTestId('link-oidc').click();
  await keycloakLogin(page, email);
  await expect(page.getByTestId('login-method-oidc')).toBeVisible();
  await expect(page.getByTestId('login-method-credential')).toBeVisible();

  await page.getByTestId('logout').click();
  await page.getByTestId('provider-oidc').click();
  await expect(page.getByTestId('current-user')).toContainText(email);

  // Unlinked: the password stays.
  await page.getByTestId('unlink-oidc').click();
  await expect(page.getByTestId('login-method-oidc')).toHaveCount(0);
  await expect(page.getByTestId('link-oidc')).toBeVisible();
});

test("an unconfirmed password account with the same email isn't linked automatically", async ({ page }) => {
  const email = uniqueEmail();
  await page.goto('/');
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('signup').click();
  await page.getByTestId('logout').click();

  await keycloakUser(email);
  await page.getByTestId('provider-oidc').click();
  await keycloakLogin(page, email);
  await expect(page.getByTestId('error')).toContainText('An account already uses this email address');
  await expect(page.getByTestId('current-user')).toHaveCount(0);
  expect(new URL(page.url()).pathname).toBe('/');
});
