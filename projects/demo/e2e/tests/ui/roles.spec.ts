import { expect, test } from '@playwright/test';
import { PASSWORD, uniqueEmail } from '../helpers';

/** The demo's admin card, shown to users with the admin role (docs/authentication.md, "Roles"). */
test('only admins see the admin card', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('email').fill(uniqueEmail());
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('signup').click();
  await expect(page.getByTestId('current-user')).toBeVisible();
  await expect(page.getByTestId('admin')).toHaveCount(0);
  await page.getByTestId('logout').click();

  // The local seed's admin (db/seeds/local/R__4_010_admin.sql).
  await page.getByTestId('email').fill('admin@demo.localhost');
  await page.getByTestId('password').fill(PASSWORD);
  await page.getByTestId('login').click();
  await expect(page.getByTestId('admin')).toContainText(
    /\d+ users, \d+ projects\./,
  );
});
