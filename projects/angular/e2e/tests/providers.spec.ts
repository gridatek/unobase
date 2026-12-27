import { expect, type Page, test } from '@playwright/test';

import { ADMIN, button, logIn, signUp } from './pages';

/**
 * Login with a provider (docs/auth/social-login.md): no real one here. The browser is told that GitHub and an OpenID Connect
 * one are on, and what the backend is asked is checked; the login itself: the framework's own tests, and the demo's.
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

/** What the page asks at this address, answered with the provider's page: this one. */
async function asked(page: Page, path: string, action: () => Promise<void>): Promise<unknown> {
  await page.route(`**/api/auth/${path}`, (route) =>
    route.fulfill({ json: { url: new URL('/login?at=provider', page.url()).href, redirect: true } }),
  );
  const request = page.waitForRequest(`**/api/auth/${path}`);
  await action();
  await page.waitForURL('**/login?at=provider');
  return (await request).postDataJSON();
}

test('a button per provider, to log in and to sign up, then the page asked for', async ({ page }) => {
  await page.goto('/signup');
  await expect(button(page, 'Continue with Company account')).toBeVisible();
  await page.goto('/files');
  const login = await asked(page, 'sign-in/social', () => button(page, 'Continue with GitHub').click());
  expect(login).toMatchObject({ provider: 'github', callbackURL: '/files', errorCallbackURL: '/login' });
});

test('back from a provider that refused: why', async ({ page }) => {
  await page.goto('/login?error=access_denied');
  await expect(page.getByRole('alert')).toHaveText('Login cancelled.');
  await page.goto('/login?error=something_new');
  await expect(page.getByRole('alert')).toHaveText("This login didn't work (something_new).");
});

test('providers that cannot be read: said, and the password still logs in', async ({ page }) => {
  await page.route('**/api/auth/config', (route) => route.abort());
  await page.goto('/login');
  await expect(page.getByRole('alert')).toHaveText('No connection to the server. Try again.');
  await logIn(page, ADMIN);
  await expect(page.getByTestId('current-user')).toHaveText(ADMIN);
});

test('in the settings, linked accounts that cannot be read: said, none to link again', async ({ page }) => {
  await signUp(page);
  await page.route('**/api/auth/list-accounts', (route) => route.abort());
  await page.goto('/settings');
  const section = page.getByRole('region', { name: 'Login providers' });
  await expect(section.getByRole('alert')).toHaveText('No connection to the server. Try again.');
  await expect(section.getByRole('button')).toHaveCount(0);
});

test('in the settings: linked, unlinked, refused', async ({ page }) => {
  await signUp(page);
  let linked = false;
  await page.route('**/api/auth/list-accounts', (route) =>
    route.fulfill({
      json: [{ id: '1', providerId: 'credential' }, ...(linked ? [{ id: '2', providerId: 'github' }] : [])],
    }),
  );
  await page.goto('/settings');
  const section = page.getByRole('region', { name: 'Login providers' });
  const link = await asked(page, 'link-social', () => section.getByRole('button', { name: 'Link GitHub' }).click());
  expect(link).toMatchObject({ provider: 'github', callbackURL: '/settings', errorCallbackURL: '/settings?linking' });

  await page.goto('/settings?linking&error=unable_to_link_account');
  await expect(page.getByRole('alert')).toHaveText("This provider doesn't say that your email address is yours: it can't be linked.");

  linked = true;
  await page.goto('/settings');
  await page.route('**/api/auth/unlink-account', (route) =>
    route.fulfill({ status: 403, json: { code: 'SESSION_NOT_FRESH', message: 'Session is not fresh' } }),
  );
  await section.getByRole('button', { name: 'Unlink GitHub' }).click();
  await expect(section.getByRole('alert')).toHaveText('Log out and in again first: your login is more than a day old.');

  await page.route('**/api/auth/unlink-account', (route) => {
    expect(route.request().postDataJSON()).toEqual({ accountId: '2' });
    linked = false;
    return route.fulfill({ json: { status: true } });
  });
  await section.getByRole('button', { name: 'Unlink GitHub' }).click();
  await expect(section.getByRole('button', { name: 'Link GitHub' })).toBeVisible();
});
