import { expect, PAGES, test } from './pages';

/** On a desktop: what search engines and link previews read, on every page. */

const SITE = 'https://unobase.dev';

test.describe('every page has its title, description, canonical URL and preview tags', () => {
  for (const path of PAGES) {
    test(path, async ({ page }) => {
      const response = await page.goto(path);
      expect(response!.status()).toBe(200);
      const head = await page.evaluate(() => ({
        title: document.title,
        description: document.querySelectorAll('meta[name="description"]'),
        canonicals: [...document.querySelectorAll('link[rel="canonical"]')].map((link) => link.getAttribute('href')),
        og: document.querySelector('meta[property="og:url"]')?.getAttribute('content'),
        image: document.querySelector('meta[property="og:image"]')?.getAttribute('content'),
        robots: document.querySelector('meta[name="robots"]'),
        jsonLd: document.querySelectorAll('script[type="application/ld+json"]').length,
      }));
      const description = await page.locator('meta[name="description"]').getAttribute('content');
      expect(head.title).not.toBe('');
      expect(description!.length, 'description').toBeGreaterThan(20);
      expect(description!.length, 'description').toBeLessThanOrEqual(160);
      expect(head.canonicals).toEqual([SITE + path]);
      expect(head.og).toBe(SITE + path);
      expect(head.image).toBe(`${SITE}/og.png`);
      expect(head.robots).toBeNull();
      expect(head.jsonLd).toBe(1);
    });
  }
});

test('an unknown address is the 404 page, kept out of search results', async ({ page }) => {
  const response = await page.goto('/docs/no-such-page');
  expect(response!.status()).toBe(404);
  await expect(page.locator('h1')).toHaveText("This page doesn't exist");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex');
});

test('addresses with a trailing slash or .html redirect to the page', async ({ request }) => {
  for (const address of ['/docs/', '/docs/quick-start/', '/docs/quick-start.html']) {
    const response = await request.get(address, { maxRedirects: 0 });
    expect([301, 308], address).toContain(response.status());
    expect(new URL(response.headers()['location'], 'http://x').pathname, address).toBe(
      address.replace(/(\/|\.html)$/, ''),
    );
  }
});

test('robots.txt allows everything and names the sitemap', async ({ request }) => {
  const robots = await (await request.get('/robots.txt')).text();
  expect(robots).toContain('Allow: /');
  expect(robots).toContain(`Sitemap: ${SITE}/sitemap.xml`);
});
