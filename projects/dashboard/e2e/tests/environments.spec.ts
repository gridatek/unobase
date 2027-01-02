import { expect, type Page, test } from '@playwright/test';

import { ADMIN, BASE_URL, logIn, open } from './pages';

/** The project's environments (frontend/src/app/environments.ts): which one a page is about, and the way to the others. */
const PRODUCTION = 'https://dashboard.example.com';
const STAGING = 'https://dashboard.staging.example.com';

const environment = (page: Page) => page.getByTestId('environment');
const colour = (page: Page) => environment(page).evaluate((bar) => getComputedStyle(bar).backgroundColor);
const environments = (page: Page) => page.getByRole('navigation', { name: 'Environments' });

/** This dashboard, answering at another address too: that of an environment which isn't running here. */
async function alsoAt(page: Page, origin: string): Promise<void> {
  await page.route(`${origin}/**`, async (route) => {
    const { pathname, search } = new URL(route.request().url());
    if (pathname === '/config.json') return route.fulfill({ json: { backendUrl: origin } });
    const headers = { ...route.request().headers(), origin: BASE_URL };
    return route.fulfill({ response: await route.fetch({ url: `${BASE_URL}${pathname}${search}`, headers }) });
  });
}

// What a page still asks for when its test ends is answered first.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'wait' }));

test('which environment it is: on the login, on each page, on a phone', async ({ page }) => {
  await page.goto('/login');
  await expect(environment(page)).toHaveText('local');
  await logIn(page, ADMIN);
  for (const link of ['Overview', 'Users', 'My account']) {
    await open(page, link);
    await expect(environment(page), link).toHaveText('local');
  }
  await expect(environments(page).getByRole('link')).toHaveText(['local', 'staging', 'production']);
  await expect(environments(page).getByRole('link', { name: 'local' })).toHaveAttribute('aria-current', 'page');

  await page.setViewportSize({ width: 390, height: 800 });
  await expect(environments(page)).toBeHidden();
  await expect(environment(page)).toBeInViewport();
  await page.mouse.wheel(0, 2000);
  await expect(environment(page)).toBeInViewport();
});

test('another environment: the same page there, and production looks different', async ({ page }) => {
  await alsoAt(page, STAGING);
  await alsoAt(page, PRODUCTION);
  await logIn(page, ADMIN);
  await page.getByRole('link', { name: 'Failed jobs' }).click();
  await expect(page).toHaveURL(`${BASE_URL}/jobs?status=failed`);
  const local = await colour(page);

  await environments(page).getByRole('link', { name: 'staging' }).click();
  await expect(page).toHaveURL(`${STAGING}/jobs?status=failed`);
  await expect(environment(page)).toHaveText('staging');
  expect(await colour(page)).toBe(local);

  await environments(page).getByRole('link', { name: 'production' }).click();
  await expect(page).toHaveURL(`${PRODUCTION}/jobs?status=failed`);
  await expect(environment(page)).toHaveText('production');
  expect(await colour(page)).not.toBe(local);
  await expect(environments(page).getByRole('link', { name: 'production' })).toHaveAttribute('aria-current', 'page');

  // The address follows the page.
  await open(page, 'Users');
  await expect(environments(page).getByRole('link', { name: 'staging' })).toHaveAttribute('href', `${STAGING}/users`);
});

test('an address that nobody listed: its own name, and careful as in production', async ({ page }) => {
  await alsoAt(page, PRODUCTION);
  await alsoAt(page, 'https://preview.example.com');
  await page.goto(`${PRODUCTION}/login`);
  await expect(environment(page)).toHaveText('production');
  const production = await colour(page);
  await page.goto('https://preview.example.com/login');
  await expect(environment(page)).toHaveText('preview.example.com');
  expect(await colour(page)).toBe(production);
});
