import { expect, PAGES, test } from './pages';

/** On phones (320 px, Pixel 7) and a tablet: the projects of playwright.config.ts that run this file. */

test.describe('every page fits the screen', () => {
  for (const path of PAGES) {
    test(path, async ({ page }) => {
      await page.goto(path);
      // What sticks out to the right, outside a scrolling box (code blocks and tables scroll on their own).
      const wide = await page.evaluate(() => {
        const width = document.documentElement.clientWidth;
        const scrolls = (element: Element) => {
          for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
            if (/(auto|scroll|hidden)/.test(getComputedStyle(parent).overflowX)) return true;
          }
          return false;
        };
        return [...document.querySelectorAll('body *')]
          .filter((element) => element.getBoundingClientRect().right > width + 1 && !scrolls(element))
          .slice(0, 3)
          .map((element) => `<${element.tagName.toLowerCase()} class="${element.getAttribute('class') ?? ''}">`);
      });
      expect(wide, 'elements wider than the screen').toEqual([]);
    });
  }
});

test('the header stays on one line', async ({ page }) => {
  for (const path of ['/', '/docs/quick-start']) {
    await page.goto(path);
    expect((await page.locator('header').boundingBox())!.height, path).toBeLessThanOrEqual(72);
  }
});

test('links and buttons are big enough to tap (24 px at least)', async ({ page }) => {
  await page.goto('/docs/features/jobs');
  const small = await page.evaluate(() =>
    [...document.querySelectorAll('header a, header button, footer a, summary')]
      .map((element) => ({ text: element.textContent!.trim(), box: element.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && box.height < 24)
      .map(({ text, box }) => `${text || '(icon)'}: ${Math.round(box.height)} px`),
  );
  expect(small).toEqual([]);
});

test('the docs menu opens, navigates and closes by touch', async ({ page }) => {
  await page.goto('/docs/features/jobs');
  await page.getByText('Docs menu').tap();
  await page.locator('details nav').getByRole('link', { name: 'Realtime', exact: true }).tap();
  await expect(page).toHaveURL(/\/docs\/features\/realtime$/);
  await expect(page.locator('article h1')).toHaveText('Realtime');
  await expect(page.locator('details')).not.toHaveAttribute('open');
});

test('a code block shows its copy button without hover', async ({ page }) => {
  await page.goto('/docs/quick-start');
  await expect(page.locator('.code-block .copy').first()).toHaveCSS('opacity', '1');
});

test('the theme toggles by touch', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Dark mode' }).tap();
  await expect(page.locator('html')).toHaveClass(/dark/);
});
