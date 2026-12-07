/** Where the company's apps are: each project's ports (its .env.example). */
import { expect, type Page } from '@playwright/test';

export const ACCOUNTS = process.env['E2E_ACCOUNTS_URL'] ?? 'http://localhost:10200';
export const SHOP = process.env['E2E_SHOP_URL'] ?? 'http://localhost:10300';
/** The shop's Mailpit (docs/email.md): the emails the shop sent. */
export const SHOP_MAILPIT = process.env['E2E_SHOP_MAILPIT_URL'] ?? 'http://localhost:10305';

/** The company's admin (projects/accounts/db/seeds/local): an admin of the login server, and in the shop. */
export const ADMIN = 'admin@accounts.localhost';
export const PASSWORD = 'correct-horse-battery';

export function uniqueEmail(): string {
  return `user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@company.test`;
}

/** Logs in to the shop on the login server's page: a new account (signup) or an existing one. */
export async function shopLogin(page: Page, email: string, signup = false): Promise<void> {
  await page.goto(SHOP);
  await page.getByTestId('login').click();
  // The login server's page, opened by the shop.
  await expect(page.getByTestId('login-request')).toContainText('shop');
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId(signup ? 'signup' : 'login').click();
  await expect(page).toHaveURL(new RegExp(`^${SHOP}/`));
  await expect(page.getByTestId('current-user')).toContainText(email);
}

/** The subjects of the emails the shop sent to an address, once at least `count` have arrived. */
export async function shopInbox(address: string, count = 1): Promise<string[]> {
  let subjects: string[] = [];
  await expect
    .poll(
      async () => {
        const search = await fetch(`${SHOP_MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`);
        subjects = ((await search.json()) as { messages: { Subject: string }[] }).messages.map((m) => m.Subject);
        return subjects.length;
      },
      { message: `${count} email(s) to ${address}`, timeout: 15_000 },
    )
    .toBeGreaterThanOrEqual(count);
  return subjects;
}
