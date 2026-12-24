/** Where the company's apps are: each project's ports (its unobase/unobase.yaml's ports). */
import { expect, type Page } from '@playwright/test';

export const ACCOUNTS = process.env['E2E_ACCOUNTS_URL'] ?? 'http://localhost:10200';
export const SHOP = process.env['E2E_SHOP_URL'] ?? 'http://localhost:10300';
export const HELPDESK = process.env['E2E_HELPDESK_URL'] ?? 'http://localhost:10400';
/** An app of another company (not trusted on accounts: the consent page). */
export const PARTNER = process.env['E2E_PARTNER_URL'] ?? 'http://localhost:10500';
/** The partner's admin, apart from its backend (docs/features/admin.md, option 3): projects/partner/admin-backend. */
export const PARTNER_ADMIN = process.env['E2E_PARTNER_ADMIN_URL'] ?? 'http://localhost:10508';
/** The shop's Mailpit (docs/features/email.md): the emails the shop sent. */
export const SHOP_MAILPIT = process.env['E2E_SHOP_MAILPIT_URL'] ?? 'http://localhost:10305';

/**
 * The company's admin (projects/accounts/unobase/db/seeds/local): an admin of the login server; of the shop, and an agent
 * of the helpdesk, by their own local seeds.
 */
export const ADMIN = 'admin@accounts.localhost';
/** An admin of the partner (its local seed): its admin page shows it the admin. */
export const PARTNER_ADMIN_USER = 'partner.admin@accounts.localhost';
export const PASSWORD = 'correct-horse-battery';

export function uniqueEmail(): string {
  return `user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@company.test`;
}

/**
 * Logs in to one of the company's apps on the login server's page: a new account (signup) or an existing one. Already
 * logged in there (single sign-on, from another app), the login server sends the browser straight back.
 */
export async function appLogin(
  page: Page,
  app: string,
  clientId: string,
  email: string,
  signup = false,
): Promise<void> {
  await page.goto(app);
  await page.getByTestId('login').click();
  const loggedIn = page.getByTestId('current-user');
  // The login server's page, opened by the app; or back already.
  await expect(page.getByTestId('login-request').or(loggedIn)).toBeVisible();
  if (!(await loggedIn.isVisible())) {
    await expect(page.getByTestId('login-request')).toContainText(clientId);
    await page.getByTestId('email').fill(email);
    await page.getByTestId('password').fill(PASSWORD);
    await page.getByTestId(signup ? 'signup' : 'login').click();
  }
  await expect(page).toHaveURL(new RegExp(`^${app}/`));
  await expect(loggedIn).toContainText(email);
}

export const shopLogin = (page: Page, email: string, signup = false) => appLogin(page, SHOP, 'shop', email, signup);
export const helpdeskLogin = (page: Page, email: string, signup = false) =>
  appLogin(page, HELPDESK, 'helpdesk', email, signup);

/**
 * Logs in to the partner. The login server's form when not logged in there; then its consent page, unless the user
 * allowed the partner before: `allow` answers it (true or false), or the test checks it isn't shown (null).
 */
export async function partnerLogin(page: Page, email: string, options: { signup?: boolean; allow?: boolean | null } = {}) {
  await page.goto(PARTNER);
  await page.getByTestId('login').click();
  const consent = page.getByTestId('consent');
  const loggedIn = page.getByTestId('current-user');
  const form = page.getByTestId('login-request');
  await expect(form.or(consent).or(loggedIn)).toBeVisible();
  if (await form.isVisible()) {
    await expect(form).toContainText('partner');
    await page.getByTestId('email').fill(email);
    await page.getByTestId('password').fill(PASSWORD);
    await page.getByTestId(options.signup ? 'signup' : 'login').click();
    await expect(consent.or(loggedIn)).toBeVisible();
  }
  if (options.allow === null || options.allow === undefined) {
    await expect(loggedIn).toContainText(email);
    return;
  }
  await expect(consent).toContainText('Partner Rewards wants to use your company account');
  await page.getByTestId(options.allow ? 'consent-allow' : 'consent-deny').click();
  await expect(page).toHaveURL(new RegExp(`^${PARTNER}/`));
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
