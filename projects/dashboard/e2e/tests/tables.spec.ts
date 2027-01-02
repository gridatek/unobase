import { type Browser, expect, type Page, test } from '@playwright/test';

import { ADMIN, BASE_URL, button, field, logIn, open, PASSWORD, someoneElse, uniqueEmail } from './pages';

/** The project's tables (docs/features/admin.md, "The tables"): everyone's rows, or those a user sees. */

const row = (page: Page, text: string) => page.getByRole('row').filter({ hasText: text });

/** A user of the project, with a note of theirs. */
async function writer(browser: Browser, note: string): Promise<string> {
  const { page, email } = await someoneElse(browser);
  expect((await page.request.post('/api/rpc/add_note', { data: { note }, headers: { Origin: BASE_URL } })).ok()).toBe(true);
  await page.context().close();
  return email;
}

async function openTable(page: Page, name: string): Promise<void> {
  await open(page, 'Tables');
  await page.getByRole('navigation', { name: 'Tables' }).getByRole('link', { name }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
}

test("a table: everyone's rows, then a user's, then a visitor's", async ({ page, browser }) => {
  const ada = await writer(browser, `Ada's ${uniqueEmail()}`);
  await writer(browser, `Bob's ${uniqueEmail()}`);
  await logIn(page, ADMIN);
  await openTable(page, 'public.notes');
  await expect(page).toHaveURL(/\/tables\/public\.notes$/);
  for (const text of ['id', 'user_id', 'note', "Ada's", "Bob's"]) await expect(row(page, text).first(), text).toBeVisible();

  await field(page, 'See as').selectOption('A user');
  await field(page, 'Their email').fill(ada);
  await field(page, 'Their email').press('Enter');
  await expect(page).toHaveURL(new RegExp(`\\?as=${ada}$`));
  await expect(page.getByRole('row')).toHaveCount(2);
  await expect(row(page, "Ada's")).toBeVisible();

  // Kept by the address: a reload, or the same page in another environment.
  await page.reload();
  await expect(field(page, 'Their email')).toHaveValue(ada);
  await expect(page.getByRole('row')).toHaveCount(2);

  await field(page, 'Their email').fill('nobody@example.com');
  await field(page, 'Their email').press('Enter');
  await expect(page.getByRole('alert')).toHaveText('No user has the address nobody@example.com');
  await expect(row(page, "Ada's")).toHaveCount(0);

  await field(page, 'See as').selectOption('A visitor');
  await expect(page.getByText('No rows')).toBeVisible();
  await field(page, 'See as').selectOption('Everyone');
  await expect(row(page, "Bob's").first()).toBeVisible();
  await expect(page).toHaveURL(/\/tables\/public\.notes$/);
});

// Hundreds of rows, which the backend's own tests have.
test('a table, 100 rows at a time; what is empty, long, or not protected is said', async ({ page }) => {
  await page.route('**/api/admin/tables', (route) =>
    route.fulfill({ json: [{ name: 'public.plans', rows: 1204, rowLevelSecurity: false }] }));
  await page.route('**/api/admin/tables/public.plans?*', (route) => {
    const after = new URL(route.request().url()).searchParams.get('after');
    const columns = [{ name: 'id', type: 'bigint', key: true }, { name: 'about', type: 'text', key: false }];
    return route.fulfill({ json: after === '["102"]' ? { columns, rows: [['1', 'The first']], next: null } : { columns, rows: [['102', null]], next: '["102"]' } });
  });
  await logIn(page, ADMIN);
  await openTable(page, 'public.plans');
  await expect(page.getByText('About 1,204 rows')).toBeVisible();
  await expect(page.getByText('No row-level security')).toBeVisible();
  await expect(row(page, '102')).toContainText('null');
  await expect(button(page, 'First')).toBeDisabled();
  await button(page, 'Next 100').click();
  await expect(row(page, 'The first')).toBeVisible();
  await expect(row(page, '102')).toHaveCount(0);
  await expect(button(page, 'Next 100')).toBeDisabled();
  await button(page, 'First').click();
  await expect(row(page, '102')).toBeVisible();
});

test('an admin without the right to read them: no tables', async ({ page }) => {
  await logIn(page, ADMIN);
  await expect(page.getByTestId('users')).toBeVisible();
  const email = uniqueEmail();
  const data = { email, name: 'Grace Hopper', password: PASSWORD, role: 'admin' };
  expect((await page.request.post('/api/auth/admin/create-user', { data, headers: { Origin: BASE_URL } })).ok()).toBe(true);
  await logIn(page, email);
  await expect(page.getByTestId('users')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link')).toHaveText(['Overview', 'Users', 'Jobs', 'Emails', 'Files', 'My account']);
  await page.goto('/tables');
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
});
