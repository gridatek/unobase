import { expect, test } from '@playwright/test';
import { uniqueEmail } from '../helpers';
import { inbox, mailpitUrl } from '../mailpit';

/** Email login (docs/auth/passwordless.md): a code by email, read in Mailpit; typed, or through the email's link. */
test.skip(!mailpitUrl, 'needs Mailpit: set E2E_MAILPIT_URL');

/** The code and the link of the newest login email to an address. */
async function loginEmail(address: string): Promise<{ code: string; link: URL }> {
  const email = (await inbox(address)).find((e) => e.subject === 'Your login code');
  expect(email, `a login email to ${address}`).toBeTruthy();
  return {
    code: /code is (\d{6})/.exec(email!.text)![1]!,
    link: new URL(/(http\S+\/email-login\?\S+)/.exec(email!.text)![1]!),
  };
}

test('sign up with a code typed from the email: the address is confirmed, no password', async ({ page }) => {
  const email = uniqueEmail();
  await page.goto('/');
  await page.getByTestId('email').fill(email);
  await page.getByTestId('email-login').click();
  await expect(page.getByTestId('notice')).toContainText(`We sent a login code to ${email}`);

  const { code } = await loginEmail(email);
  await page.getByTestId('login-code').fill(code);
  await page.getByTestId('verify-code').click();
  await expect(page.getByTestId('current-user')).toContainText(email);
  await expect(page.getByTestId('unverified')).toBeHidden();
});

test("the email's link logs in on its page", async ({ page }) => {
  const email = uniqueEmail();
  await page.goto('/');
  await page.getByTestId('email').fill(email);
  await page.getByTestId('email-login').click();
  await expect(page.getByTestId('login-code')).toBeVisible();

  const { link } = await loginEmail(email);
  await page.goto(link.pathname + link.search);
  await expect(page.getByTestId('current-user')).toContainText(email);
  expect(new URL(page.url()).pathname).toBe('/');
});

test('a wrong code is refused', async ({ page }) => {
  const email = uniqueEmail();
  await page.goto('/');
  await page.getByTestId('email').fill(email);
  await page.getByTestId('email-login').click();
  const { code } = await loginEmail(email);
  await page.getByTestId('login-code').fill(code === '000000' ? '111111' : '000000');
  await page.getByTestId('verify-code').click();
  await expect(page.getByTestId('error')).toContainText('This code is wrong or has expired');
  await expect(page.getByTestId('current-user')).toHaveCount(0);
});
