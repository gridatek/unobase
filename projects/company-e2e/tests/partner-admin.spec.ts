import { expect, type Page, test } from '@playwright/test';

import { ACCOUNTS, ADMIN, PARTNER_ADMIN, PARTNER_ADMIN_USER, PASSWORD } from './apps';

/**
 * The partner's admin runs apart from its backend, on its own address (docs/features/admin.md, option 3). Its page logs
 * in at accounts with a client of its own, partner-admin (admin-frontend.auth-client-id), whose tokens carry the
 * partner's roles, and comes back to itself, /admin/ (projects/accounts/unobase/db/seeds/local).
 */
async function adminLogin(page: Page, email: string): Promise<void> {
  await page.goto(`${PARTNER_ADMIN}/admin/`);
  await page.getByRole('button', { name: 'Log in' }).click();
  // The login server's form, for the admin page's own client.
  await expect(page).toHaveURL(new RegExp(`^${ACCOUNTS}/`));
  await expect(page.getByTestId('login-request')).toHaveText('To continue to partner-admin.');
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('login').click();
  // Another company's app: the consent page, unless the user allowed it in an earlier test or run.
  const consent = page.getByTestId('consent');
  const back = page.getByRole('heading', { name: 'Admin', exact: true });
  await expect(consent.or(back)).toBeVisible();
  if (await consent.isVisible()) {
    await expect(consent).toContainText('Partner Rewards admin');
    await page.getByTestId('consent-allow').click();
  }
  await expect(page).toHaveURL(`${PARTNER_ADMIN}/admin/`);
}

test("the partner's admin: its own client at accounts, the partner's roles: a partner admin sees the admin", async ({
  page,
}) => {
  await adminLogin(page, PARTNER_ADMIN_USER);
  await expect(page.getByRole('navigation')).toBeVisible();
  await expect(page.locator('header')).toContainText('partner');
});

test("the partner's admin: the company's admin has no role at the partner (roles are per app)", async ({ page }) => {
  await adminLogin(page, ADMIN);
  await expect(page.getByText("This account doesn't have the admin role in this project.")).toBeVisible();
});
