import { expect, test } from '@playwright/test';

import { button, signUp } from './pages';

/**
 * Better Auth UI's buttons for the login providers that are on (docs/auth/social-login.md): no real one here, the browser is
 * told that two are.
 */
test.beforeEach(async ({ page, request }) => {
  // Read once, before the page: a test may end while the page asks again, and reading it then would fail.
  const config = await (await request.get('/api/auth/config')).json();
  const providers = [
    { id: 'github', name: 'GitHub' },
    { id: 'oidc', name: 'Company account' },
  ];
  await page.route('**/api/auth/config', (route) => route.fulfill({ json: { ...config, providers } }));
});

test('a button per provider, and its errors in words', async ({ page }) => {
  await page.goto('/auth/sign-in');
  await expect(button(page, 'Continue with Company account')).toBeVisible();
  const request = page.waitForRequest('**/api/auth/sign-in/social');
  await page.route('**/api/auth/sign-in/social', (route) =>
    // Where the backend comes back when the provider refused.
    route.fulfill({ json: { url: new URL('/login?error=access_denied', page.url()).href, redirect: true } }),
  );
  // Its icon has a name too.
  await page.getByRole('button', { name: 'Continue with GitHub' }).click();
  expect((await request).postDataJSON()).toMatchObject({ provider: 'github' });
  await expect(page).toHaveURL(/\/auth\/error\?error=access_denied$/);
  await expect(page.getByText(/cancel/i).first()).toBeVisible();
});

test('in the settings: each to link', async ({ page }) => {
  await signUp(page);
  await page.goto('/settings/security');
  await expect(page.getByText('Linked accounts')).toBeVisible();
  await expect(page.getByText('Company account', { exact: true })).toBeVisible();
});
