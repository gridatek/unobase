import { expect, test } from '@playwright/test';
import { PASSWORD, uniqueEmail } from '../helpers';
import { linkToken, mailpitUrl } from '../mailpit';

/** The demo's pages for the links in emails (docs/authentication.md), with the emails caught by Mailpit. */
test.skip(!mailpitUrl, 'needs Mailpit: set E2E_MAILPIT_URL');

test('the verification link confirms the address, and the banner goes away', async ({
  page,
}) => {
  const email = uniqueEmail();
  await page.goto('/');
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('signup').click();
  await expect(page.getByTestId('unverified')).toBeVisible();

  await page.goto(
    `/verify-email?token=${await linkToken(email, 'Confirm your email address')}`,
  );
  await expect(page.getByTestId('notice')).toHaveText(
    'Your email address is confirmed.',
  );
  await expect(page.getByTestId('current-user')).toBeVisible();
  await expect(page.getByTestId('unverified')).toBeHidden();
  expect(new URL(page.url()).pathname).toBe('/');
});

test('forgot password: the reset link opens the new password form', async ({
  page,
}) => {
  const email = uniqueEmail();
  await page.goto('/');
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('signup').click();
  await page.getByTestId('logout').click();

  await page.getByTestId('email').fill(email);
  await page.getByTestId('forgot-password').click();
  await expect(page.getByTestId('notice')).toContainText('we sent it a link');

  await page.goto(
    `/reset-password?token=${await linkToken(email, 'Reset your password', 2)}`,
  );
  await page.getByTestId('new-password').fill('a-brand-new-password');
  await page.getByTestId('reset-password').click();
  await expect(page.getByTestId('notice')).toHaveText(
    'Your password is changed: log in with it.',
  );

  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill('a-brand-new-password');
  await page.getByTestId('login').click();
  await expect(page.getByTestId('current-user')).toContainText(email);
});
