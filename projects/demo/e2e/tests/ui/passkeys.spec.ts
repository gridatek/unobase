import { type Page, expect, test } from '@playwright/test';
import { uniqueEmail } from '../helpers';
import { inbox, mailpitUrl } from '../mailpit';

/**
 * Passkeys (docs/auth/passwordless.md) with Chromium's virtual authenticator: a platform authenticator that verifies the
 * user (as Face ID or a fingerprint would) and keeps discoverable passkeys. The account comes from an email login, read
 * in Mailpit: adding a passkey needs a confirmed address.
 */
test.skip(!mailpitUrl, 'needs Mailpit: set E2E_MAILPIT_URL');

async function virtualAuthenticator(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}

/** Signs up with an email login: a confirmed address, logged in. */
async function emailLogin(page: Page, email: string): Promise<void> {
  await page.getByTestId('email').fill(email);
  await page.getByTestId('email-login').click();
  await expect(page.getByTestId('login-code')).toBeVisible();
  const message = (await inbox(email)).find((e) => e.subject === 'Your login code');
  await page.getByTestId('login-code').fill(/code is (\d{6})/.exec(message!.text)![1]!);
  await page.getByTestId('verify-code').click();
  await expect(page.getByTestId('current-user')).toContainText(email);
}

test('add a passkey, log out, log in with it; rename and remove it', async ({ page }) => {
  const email = uniqueEmail();
  await virtualAuthenticator(page);
  await page.goto('/');
  await emailLogin(page, email);

  await expect(page.getByTestId('passkeys')).toContainText('No passkey yet');
  await page.getByTestId('add-passkey').click();
  await expect(page.getByTestId('notice')).toContainText('Passkey "Passkey" added');
  await expect(page.getByTestId('passkey')).toHaveCount(1);
  // The user is told by email.
  await expect
    .poll(async () => (await inbox(email, 2)).map((e) => e.subject))
    .toContain('A passkey was added to your account');

  await page.getByTestId('logout').click();
  await expect(page.getByTestId('passkey-login')).toBeVisible();
  await page.getByTestId('passkey-login').click();
  await expect(page.getByTestId('current-user')).toContainText(email);
  await expect(page.getByTestId('passkey')).toContainText('Used');

  await page.getByTestId('passkey-name').fill('My laptop');
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/auth/passkeys/') && r.request().method() === 'PATCH'),
    page.getByTestId('passkey-name').press('Enter'),
  ]);
  await page.reload();
  await expect(page.getByTestId('passkey-name')).toHaveValue('My laptop');

  // Email login stays: the passkey can go.
  await page.getByTestId('remove-passkey').click();
  await expect(page.getByTestId('passkey')).toHaveCount(0);
  await page.getByTestId('logout').click();
  await page.getByTestId('passkey-login').click();
  await expect(page.getByTestId('error')).toContainText('This passkey cannot log in here');
});
