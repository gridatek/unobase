import { expect, test } from '@playwright/test';

import { ACCOUNTS, ADMIN, PARTNER_ADMIN, PASSWORD } from './apps';

/**
 * The partner's admin runs apart from its backend, on its own address (docs/features/admin.md, option 3): its page logs
 * in at accounts like the partner's frontend, and comes back to itself, /admin/, which accounts must know for the
 * partner (projects/accounts/unobase/db/seeds/local).
 */
test("the partner's admin, apart from its backend: logs in at accounts and comes back to /admin/", async ({ page }) => {
  await page.goto(`${PARTNER_ADMIN}/admin/`);
  await page.getByRole('button', { name: 'Log in' }).click();
  // The login server's form, for the partner.
  await expect(page).toHaveURL(new RegExp(`^${ACCOUNTS}/`));
  await expect(page.getByTestId('login-request')).toContainText('partner');
  await page.getByTestId('email').fill(ADMIN);
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('login').click();
  // Another company's app: the consent page, unless the admin allowed the partner in an earlier test or run.
  const consent = page.getByTestId('consent');
  const forbidden = page.getByText("This account doesn't have the admin role in this project.");
  await expect(consent.or(forbidden)).toBeVisible();
  if (await consent.isVisible()) await page.getByTestId('consent-allow').click();
  // Back on the admin, logged in: the company's admin has no role at the partner (roles are per app).
  await expect(page).toHaveURL(`${PARTNER_ADMIN}/admin/`);
  await expect(forbidden).toBeVisible();
});
