import { type Page } from '@playwright/test';

import { expect, test } from './pages';

/** On a desktop: moving around the site, in the app (no page load) where it should be. */

/** Marks the loaded page; still there after a navigation, the app navigated without loading a page. */
const mark = (page: Page) => page.evaluate(() => ((window as never as { mark: number }).mark = 1));
const marked = (page: Page) => page.evaluate(() => (window as never as { mark?: number }).mark === 1);

test('the header leads to the docs and the quick start', async ({ page }) => {
  await page.goto('/');
  await mark(page);
  await page.locator('header').getByRole('link', { name: 'Get started' }).click();
  await expect(page).toHaveURL(/\/docs\/quick-start$/);
  await expect(page.locator('article h1')).toHaveText('Quick start');
  await page.locator('header').getByRole('link', { name: 'Docs', exact: true }).click();
  await expect(page.locator('article h1')).toHaveText('Unobase docs');
  expect(await marked(page)).toBe(true);
});

test('the sidebar navigates in the app and marks the page', async ({ page }) => {
  await page.goto('/docs');
  await mark(page);
  await page.locator('aside nav').getByRole('link', { name: 'Storage', exact: true }).click();
  await expect(page).toHaveURL(/\/docs\/features\/storage$/);
  await expect(page.locator('article h1')).toHaveText('Storage');
  await expect(page).toHaveTitle('Storage · Unobase docs');
  await expect(page.locator('aside nav a[aria-current="page"]')).toHaveText('Storage');
  expect(await marked(page)).toBe(true);
});

test('a link in a doc to another doc navigates in the app, and back returns', async ({ page }) => {
  await page.goto('/docs/features/storage');
  await mark(page);
  const link = page.locator('article a[href^="/docs/"]:not(.heading-anchor)').first();
  const href = (await link.getAttribute('href'))!.split('#')[0];
  await link.click();
  await expect(page).toHaveURL(new RegExp(`${href}(#.*)?$`));
  await page.goBack();
  await expect(page.locator('article h1')).toHaveText('Storage');
  expect(await marked(page)).toBe(true);
});

test('"On this page" scrolls to the heading', async ({ page }) => {
  await page.goto('/docs/features/storage');
  const entry = page.getByRole('navigation', { name: 'On this page' }).getByRole('link').nth(2);
  const id = (await entry.getAttribute('href'))!.split('#')[1];
  await entry.click();
  await expect(page).toHaveURL(new RegExp(`#${id}$`));
  await expect
    .poll(() => page.evaluate((i) => document.getElementById(i)!.getBoundingClientRect().top, id))
    .toBeLessThan(80);
});

test('an address with a #heading scrolls to it when loaded', async ({ page }) => {
  await page.goto('/docs/get-started/configuration#every-setting');
  await expect
    .poll(() => page.evaluate(() => Math.abs(document.getElementById('every-setting')!.getBoundingClientRect().top)))
    .toBeLessThan(80);
});

test('previous and next follow the sidebar', async ({ page }) => {
  await page.goto('/docs/features/storage');
  await page.getByRole('link', { name: /Next/ }).click();
  await expect(page.locator('article h1')).toHaveText('Realtime');
  await page.getByRole('link', { name: /Previous/ }).click();
  await expect(page.locator('article h1')).toHaveText('Storage');
});

test('the copy button copies the code block', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/docs/quick-start');
  const block = page.locator('.code-block').first();
  await block.hover();
  await block.getByRole('button', { name: 'Copy the code' }).click();
  await expect(block.getByRole('button')).toHaveText('Copied');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied.replace(/\r\n/g, '\n')).toBe(await block.locator('pre').textContent());
});

test('the theme toggles and is kept after a reload', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Dark mode' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.reload();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.getByRole('button', { name: 'Dark mode' }).click();
  await expect(page.locator('html')).not.toHaveClass(/dark/);
});

test('the home page links to the deploy guides', async ({ page }) => {
  await page.goto('/');
  await page.locator('main').getByRole('link', { name: 'Hosted PostgreSQL' }).click();
  await expect(page.locator('article h1')).toHaveText('Guide: PostgreSQL on a hosted database');
});

test('the CLI page: the sidebar and the page call it CLI', async ({ page }) => {
  await page.goto('/docs');
  await page.locator('aside nav').getByRole('link', { name: 'CLI', exact: true }).click();
  await expect(page).toHaveURL(/\/docs\/get-started\/cli$/);
  await expect(page.locator('article h1')).toHaveText('CLI');
  await expect(page).toHaveTitle('CLI · Unobase docs');
});
