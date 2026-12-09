import { expect, test } from './pages';

/** On a desktop: how the pages use a wide screen. */

const box = async (page: import('@playwright/test').Page, selector: string) =>
  (await page.locator(selector).first().boundingBox())!;

test.describe('on a wide screen (1920 px)', () => {
  test.use({ viewport: { width: 1920, height: 1080 } });

  test('a doc takes the whole width: the sidebar at the left, the text up to "On this page"', async ({ page }) => {
    await page.goto('/docs/features/storage');
    const sidebar = await box(page, 'aside nav[aria-label="Docs"]');
    const article = await box(page, 'article');
    const onThisPage = await box(page, 'nav[aria-label="On this page"]');
    expect(sidebar.x, 'the sidebar at the left edge').toBeLessThan(48);
    expect(onThisPage.x + onThisPage.width, '"On this page" at the right edge').toBeGreaterThan(1920 - 48);
    expect(onThisPage.x - (article.x + article.width), 'between the text and "On this page"').toBeLessThan(64);
  });

  test('tables wrap their text to the width, instead of scrolling', async ({ page }) => {
    await page.goto('/docs/features/storage');
    const cut = await page.evaluate(
      () =>
        [...document.querySelectorAll('article .typeset-scroll')].filter((box) => box.scrollWidth > box.clientWidth)
          .length,
    );
    expect(cut, 'tables scrolling on a wide screen').toBe(0);
  });

  test('on a doc, the header lines up with the sidebar; on the home page, with the content', async ({ page }) => {
    await page.goto('/docs/features/storage');
    expect(Math.abs((await box(page, 'header a')).x - (await box(page, 'aside nav')).x)).toBeLessThan(2);
    await page.goto('/');
    expect(Math.abs((await box(page, 'header a')).x - (await box(page, 'main h1')).x)).toBeLessThan(2);
  });
});
