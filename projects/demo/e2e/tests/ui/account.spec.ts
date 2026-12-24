import { expect, type Page, test } from '@playwright/test';
import { PASSWORD, uniqueEmail } from '../helpers';
import { emailLink, mailpitUrl } from '../mailpit';

/** The user's own account (docs/auth/account.md) in the demo: name, other devices, password, address, deletion. */
async function login(page: Page, email: string, password = PASSWORD): Promise<void> {
  await page.goto('/');
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill(password);
  await page.getByTestId('login').click();
}

async function signup(page: Page, email: string): Promise<void> {
  await page.goto('/');
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('signup').click();
  await expect(page.getByTestId('current-user')).toContainText(email);
}

test('name, another device logged out, a new password, the account deleted', async ({ page, browser }) => {
  const email = uniqueEmail();
  await signup(page, email);
  await page.getByTestId('name').fill('Ada Lovelace');
  await page.getByTestId('save-name').click();
  await expect(page.getByTestId('notice')).toHaveText('Saved.');

  const phone = await (await browser.newContext()).newPage();
  await login(phone, email);
  await expect(phone.getByTestId('name')).toHaveValue('Ada Lovelace');
  await page.reload();
  await expect(page.getByTestId('session')).toHaveCount(2);
  await page.getByTestId('end-session').click();
  await expect(page.getByTestId('session')).toHaveCount(1);
  await phone.reload();
  await expect(phone.getByTestId('login')).toBeVisible();

  const password = 'another-horse-battery';
  await page.getByTestId('account-password').fill(PASSWORD);
  await page.getByTestId('account-new-password').fill(password);
  await page.getByTestId('change-password').click();
  await expect(page.getByTestId('notice')).toContainText('Your password is changed');
  await login(phone, email, password);
  await expect(phone.getByTestId('current-user')).toContainText(email);
  await phone.context().close();

  page.on('dialog', (dialog) => dialog.accept());
  await page.getByTestId('account-password').fill(password);
  await page.getByTestId('delete-account').click();
  await expect(page.getByTestId('notice')).toHaveText('Your account is deleted.');
  await login(page, email, password);
  await expect(page.getByTestId('error')).toContainText('Invalid email or password');
});

test('a new address: at once when the first was never confirmed, then with both agreeing', async ({ page }) => {
  test.skip(!mailpitUrl, 'needs Mailpit: set E2E_MAILPIT_URL');
  const [email, second, third] = [uniqueEmail(), uniqueEmail(), uniqueEmail()];
  await signup(page, email);
  await page.getByTestId('new-email').fill(second);
  await page.getByTestId('change-email').click();
  await expect(page.getByTestId('notice')).toContainText(second);
  await expect(page.getByTestId('current-user')).toContainText(second);
  await page.goto(await emailLink(second, 'Confirm your email address'));
  await expect(page.getByTestId('unverified')).toBeHidden();

  await page.getByTestId('new-email').fill(third);
  await page.getByTestId('change-email').click();
  await expect(page.getByTestId('notice')).toContainText(third);
  await expect(page.getByTestId('current-user')).toContainText(second);
  await page.goto(await emailLink(second, 'Change your email address', 2));
  await expect(page.getByTestId('current-user')).toContainText(second);
  await page.goto(await emailLink(third, 'Confirm your email address'));
  await expect(page.getByTestId('current-user')).toContainText(third);
});
