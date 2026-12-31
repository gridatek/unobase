import { expect, type Page, test } from '@playwright/test';

import { emailLink, inbox, mailpitUrl } from '../../../demo/e2e/tests/mailpit';
import { totp } from '../../../demo/e2e/tests/totp';
import { button, field, logIn, logOut, PASSWORD, signUp, uniqueEmail } from './pages';

/** The user's own account (docs/auth/account.md), two-factor and passkeys, on the app's settings page. */
const NEW_PASSWORD = 'another-horse-battery';
const UNREACHABLE = 'No connection to the server. Try again.';

const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });

async function openSettings(page: Page): Promise<void> {
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
}

/** A new account whose address is confirmed: two-factor and passkeys need it. */
async function signUpConfirmed(page: Page): Promise<string> {
  const email = await signUp(page);
  await page.goto(await emailLink(email, 'Confirm your email address'));
  await expect(page.getByTestId('current-user')).toHaveText(email);
  return email;
}

/** Types a code in its six inputs, each on to the next. */
async function typeCode(page: Page, code: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Digit 1 of 6' }).pressSequentially(code);
}

test('a name; another device logged out; a new password, which logs the others out', async ({ page, browser }) => {
  const email = await signUp(page);
  await openSettings(page);
  await section(page, 'Profile').getByLabel('Name').fill('Grace Hopper');
  await button(page, 'Save').click();
  await expect(page.getByText('Your name is saved')).toBeVisible();
  await page.reload();
  await expect(section(page, 'Profile').getByLabel('Name')).toHaveValue('Grace Hopper');

  const phone = await (await browser.newContext()).newPage();
  await logIn(phone, email);
  await expect(phone.getByTestId('current-user')).toHaveText(email);
  await page.reload();
  const devices = section(page, 'Where you are logged in');
  await expect(devices.getByRole('listitem')).toHaveCount(2);
  await devices.getByRole('button', { name: 'Log out there' }).click();
  await expect(devices.getByRole('listitem')).toHaveCount(1);
  await expect(devices.getByText('This device')).toBeVisible();
  await phone.goto('/');
  await expect(phone).toHaveURL(/\/login$/);

  await logIn(phone, email);
  await expect(phone.getByTestId('current-user')).toHaveText(email);
  const password = section(page, 'Password');
  await password.getByLabel('Current password').fill('not-the-password');
  await password.getByLabel('New password').fill(NEW_PASSWORD);
  await button(page, 'Change the password').click();
  await expect(password.getByRole('alert')).toHaveText('Invalid password');
  await password.getByLabel('Current password').fill(PASSWORD);
  await button(page, 'Change the password').click();
  await expect(page.getByText('Your password is changed')).toBeVisible();
  await expect(password.getByLabel('New password')).toHaveValue('');
  await phone.goto('/');
  await expect(phone).toHaveURL(/\/login$/);
  await logIn(phone, email, NEW_PASSWORD);
  await expect(phone.getByTestId('current-user')).toHaveText(email);
  await phone.context().close();
});

test('a new address: at once when the first was never confirmed, then with both agreeing', async ({ page }) => {
  test.skip(!mailpitUrl, 'needs Mailpit: set E2E_MAILPIT_URL');
  const [second, third] = [uniqueEmail(), uniqueEmail()];
  await signUp(page);
  await openSettings(page);
  const address = section(page, 'Email address');
  await expect(address.getByText('Not confirmed')).toBeVisible();
  await address.getByLabel('New address').fill(second);
  await button(page, 'Change the address').click();
  await expect(address.getByRole('status')).toHaveText(`Open the link we sent to ${second}.`);
  await expect(page.getByTestId('current-user')).toHaveText(second);
  await page.goto(await emailLink(second, 'Confirm your email address'));
  await expect(page).toHaveURL(/\/settings$/);
  await expect(address.getByText('Confirmed', { exact: true })).toBeVisible();

  await address.getByLabel('New address').fill(third);
  await button(page, 'Change the address').click();
  await expect(address.getByRole('status')).toHaveText(
    `Open the link we sent to ${second}, then the one we send to ${third}.`,
  );
  await expect(page.getByTestId('current-user')).toHaveText(second);
  await page.goto(await emailLink(second, 'Change your email address', 2));
  await page.goto(await emailLink(third, 'Confirm your email address'));
  await expect(page.getByTestId('current-user')).toHaveText(third);
});

test('a link that is too old says so, and another one can be asked', async ({ page }) => {
  test.skip(!mailpitUrl, 'needs Mailpit: set E2E_MAILPIT_URL');
  const email = await signUp(page);
  await page.goto('/api/auth/verify-email?token=wrong&callbackURL=/settings');
  const address = section(page, 'Email address');
  await expect(address.getByRole('alert')).toHaveText('This link is wrong or too old: ask for another one.');
  await button(page, 'Send the link again').click();
  await expect(address.getByRole('status')).toHaveText(`Open the link we sent to ${email}.`);
});

test('two-factor: on with a code, asked at each login, or a recovery code; off', async ({ page, browser }) => {
  test.skip(!mailpitUrl, 'needs Mailpit: set E2E_MAILPIT_URL');
  const email = await signUp(page);
  await openSettings(page);
  const twoFactor = section(page, 'Two-factor authentication');
  const dialog = page.getByRole('dialog');
  await twoFactor.getByRole('button', { name: 'Turn it on' }).click();
  await dialog.getByLabel('Your password').fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Confirm your email address');

  await page.goto(await emailLink(email, 'Confirm your email address'));
  await openSettings(page);
  await twoFactor.getByRole('button', { name: 'Turn it on' }).click();
  await dialog.getByLabel('Your password').fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(twoFactor.getByRole('img', { name: 'QR code for your authenticator app' })).toBeVisible();
  const secret = (await twoFactor.getByTestId('two-factor-key').textContent())!.trim();
  await typeCode(page, totp(secret));
  await twoFactor.getByRole('button', { name: 'Turn it on' }).click();
  await expect(twoFactor.getByRole('listitem')).toHaveCount(10);
  const recoveryCodes = await twoFactor.getByRole('listitem').allTextContents();
  await twoFactor.getByRole('button', { name: 'I kept them' }).click();
  await expect(twoFactor.getByText('On', { exact: true })).toBeVisible();

  // A code from the app; the page asked first is still the one opened.
  await logOut(page);
  await page.goto('/files');
  await field(page, 'Email').fill(email);
  await field(page, 'Password').fill(PASSWORD);
  await button(page, 'Log in').click();
  await expect(page).toHaveURL(/\/two-factor\?returnTo=%2Ffiles$/);
  await typeCode(page, '000000');
  await button(page, 'Log in').click();
  await expect(page.getByRole('alert')).toHaveText('Invalid code');
  // The next one: each works once, and one 30-second step either way is accepted.
  await page.getByRole('textbox', { name: 'Digit 1 of 6' }).fill(totp(secret, 1));
  await button(page, 'Log in').click();
  await expect(page).toHaveURL(/\/files$/);

  // A recovery code, on a device that isn't asked again.
  await logOut(page);
  await logIn(page, email);
  await button(page, 'Use a recovery code').click();
  await field(page, 'Recovery code').fill(recoveryCodes[0]!.trim());
  await field(page, "Don't ask again on this device for 30 days").check();
  await button(page, 'Log in').click();
  await expect(page.getByTestId('current-user')).toHaveText(email);
  await logOut(page);
  await logIn(page, email);
  await expect(page.getByTestId('current-user')).toHaveText(email);

  // New ones, then off: another device isn't asked either.
  await openSettings(page);
  await twoFactor.getByRole('button', { name: 'New recovery codes' }).click();
  await dialog.getByLabel('Your password').fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(twoFactor.getByRole('listitem')).toHaveCount(10);
  expect(await twoFactor.getByRole('listitem').allTextContents()).not.toContain(recoveryCodes[1]);
  await twoFactor.getByRole('button', { name: 'I kept them' }).click();
  await twoFactor.getByRole('button', { name: 'Turn it off' }).click();
  await dialog.getByLabel('Your password').fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(twoFactor.getByText('Off', { exact: true })).toBeVisible();
  const phone = await (await browser.newContext()).newPage();
  await logIn(phone, email);
  await expect(phone.getByTestId('current-user')).toHaveText(email);
  await phone.context().close();
});

test('lists that cannot be read: said, not shown as empty', async ({ page }) => {
  await signUp(page);
  await openSettings(page);
  await expect(section(page, 'Passkeys').getByText('No passkey yet')).toBeVisible();
  await expect(section(page, 'Where you are logged in').getByText('This device')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);

  await page.route(/\/api\/auth\/(config|list-sessions|passkey\/list-user-passkeys)/, (route) => route.abort());
  await page.reload();
  for (const name of ['Passkeys', 'Login providers', 'Where you are logged in']) {
    await expect(section(page, name).getByRole('alert'), name).toHaveText(UNREACHABLE);
  }
  await expect(page.getByText('No passkey yet')).toHaveCount(0);
});

test('a passkey: added, renamed, logs in, removed', async ({ page }) => {
  test.skip(!mailpitUrl, 'needs Mailpit: set E2E_MAILPIT_URL');
  // Chromium's own authenticator, which says yes as a fingerprint would.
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
  const email = await signUpConfirmed(page);
  await openSettings(page);
  const passkeys = section(page, 'Passkeys');
  await expect(passkeys.getByText('No passkey yet')).toBeVisible();
  await button(page, 'Add a passkey').click();
  const name = passkeys.getByRole('listitem').getByLabel('Name');
  await name.fill('My laptop');
  await name.press('Enter');
  await expect(page.getByText('Your passkey is renamed')).toBeVisible();
  await page.reload();
  await expect(name).toHaveValue('My laptop');
  await expect
    .poll(async () => (await inbox(email, 2)).map((e) => e.subject))
    .toContain('A passkey was added to your account');

  await logOut(page);
  await button(page, 'Log in with a passkey').click();
  await expect(page.getByTestId('current-user')).toHaveText(email);

  await openSettings(page);
  // Not without a connection: it stays, to try again.
  await expect(name).toHaveValue('My laptop');
  await page.route('**/api/auth/passkey/**', (route) => route.abort());
  await passkeys.getByRole('button', { name: 'Remove My laptop' }).click();
  await expect(passkeys.getByRole('alert')).toHaveText(UNREACHABLE);
  await page.waitForLoadState('networkidle');
  await expect(name).toHaveValue('My laptop');
  await page.unroute('**/api/auth/passkey/**');

  await passkeys.getByRole('button', { name: 'Remove My laptop' }).click();
  await expect(passkeys.getByText('No passkey yet')).toBeVisible();
  await logOut(page);
  await button(page, 'Log in with a passkey').click();
  await expect(page.getByRole('alert')).toHaveText('Passkey not found');
});

test('the account deleted, with its password', async ({ page }) => {
  const email = await signUp(page);
  await openSettings(page);
  await button(page, 'Delete my account').click();
  const dialog = page.getByRole('dialog', { name: 'Delete your account?' });
  await dialog.getByLabel('Your password').fill('not-the-password');
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Invalid password');
  await dialog.getByLabel('Your password').fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByText('Your account is deleted')).toBeVisible();
  await logIn(page, email);
  await expect(page.getByRole('alert')).toHaveText('Invalid email or password');
});
