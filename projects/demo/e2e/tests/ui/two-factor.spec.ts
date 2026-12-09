import { type Page, expect, test } from '@playwright/test';
import { PASSWORD, uniqueEmail } from '../helpers';
import { totp } from '../totp';

/**
 * Two-factor authentication (docs/auth/two-factor.md) in the demo: set up with the key shown under the QR code (the codes
 * are computed from it, as an authenticator app does), then logins ask for a code or a recovery code.
 *
 * Each code works once: the codes used here are one 30-second step apart (previous, current, next), all accepted.
 */
async function passwordLogin(page: Page, email: string): Promise<void> {
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('login').click();
  await expect(page.getByTestId('two-factor-code')).toBeVisible();
}

test('turn it on, log in with a code, then with a recovery code; turn it off', async ({ page }) => {
  const email = uniqueEmail();
  await page.goto('/');
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('signup').click();
  await expect(page.getByTestId('current-user')).toContainText(email);

  await expect(page.getByTestId('two-factor-status')).toContainText('Off');
  await page.getByTestId('two-factor-password').fill(PASSWORD);
  await page.getByTestId('set-up-two-factor').click();
  await expect(page.getByTestId('two-factor-qr')).toBeVisible();
  const secret = (await page.getByTestId('two-factor-secret').textContent())!.trim();
  await page.getByTestId('two-factor-setup-code').fill(totp(secret, -1));
  await page.getByTestId('enable-two-factor').click();
  await expect(page.getByTestId('two-factor-status')).toContainText('On');
  const recoveryCodes = await page.getByTestId('recovery-codes').locator('code').allTextContents();
  expect(recoveryCodes).toHaveLength(10);

  // A code from the app.
  await page.getByTestId('logout').click();
  await passwordLogin(page, email);
  await page.getByTestId('two-factor-code').fill('000000');
  await page.getByTestId('verify-two-factor').click();
  await expect(page.getByTestId('error')).toContainText('This code is wrong');
  await page.getByTestId('two-factor-code').fill(totp(secret));
  await page.getByTestId('verify-two-factor').click();
  await expect(page.getByTestId('current-user')).toContainText(email);

  // A recovery code.
  await page.getByTestId('logout').click();
  await passwordLogin(page, email);
  await page.getByTestId('use-recovery-code').click();
  await page.getByTestId('two-factor-code').fill(recoveryCodes[0]!);
  await page.getByTestId('verify-two-factor').click();
  await expect(page.getByTestId('current-user')).toContainText(email);

  // Off: logins stop asking.
  await page.getByTestId('two-factor-manage-code').fill(totp(secret, 1));
  await page.getByTestId('two-factor-password').fill(PASSWORD);
  await page.getByTestId('disable-two-factor').click();
  await expect(page.getByTestId('two-factor-status')).toContainText('Off');
  await page.getByTestId('logout').click();
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('login').click();
  await expect(page.getByTestId('current-user')).toContainText(email);
});
