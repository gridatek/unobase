import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, PAGES, test } from './pages';

/** The version builders get from npm: every @unobase package has it (one version, one release), the CLI's here. */
const { version } = JSON.parse(
  readFileSync(
    join(process.cwd(), 'framework', 'packages', 'cli', 'package.json'),
    'utf8',
  ),
) as { version: string };

test("the home page says the packages' version on npm, from their package.json (never a stale one)", async ({
  page,
}) => {
  const [major, minor] = version.split('.');
  await page.goto('/');
  await expect(page.getByText(/ on npm · MIT/)).toHaveText(
    `${major}.${minor} on npm · MIT${major === '0' ? ' · not 1.0 yet' : ''}`,
  );
});

test('every `npx unobase init` on the home page runs in the Unobase folder, made first (init makes none)', async ({
  page,
}) => {
  await page.goto('/');
  const blocks = await page.locator('code, pre').filter({ hasText: 'npx unobase init' }).allTextContents();
  expect(blocks.length).toBeGreaterThan(0);
  for (const block of blocks) {
    // One command per line: Windows PowerShell 5.1 (Windows' default) refuses &&.
    expect(block, block).not.toContain('&&');
    const lines = block.split('\n').map((line) => line.trim()).filter(Boolean);
    expect(lines.indexOf('mkdir unobase'), block).toBeGreaterThan(-1);
    expect(lines.indexOf('cd unobase'), block).toBe(lines.indexOf('mkdir unobase') + 1);
    expect(lines.indexOf('npx unobase init'), block).toBeGreaterThan(lines.indexOf('cd unobase'));
  }
});

test('the homepage, README and link previews introduce the same framework', async ({ page }) => {
  await page.goto('/');
  const headline = await page.locator('main h1').innerText();
  const summary = await page.locator('main h1 + p').innerText();
  const readme = readFileSync(join(process.cwd(), 'README.md'), 'utf8');
  const tagline = 'The PostgreSQL-first backend framework for Node.js';
  expect(headline).toBe(tagline + '.');
  expect(readme).toContain(headline);
  expect(readme).toContain(summary);
  await expect(page).toHaveTitle('Unobase — ' + tagline);
  for (const tag of ['name="description"', 'property="og:description"', 'name="twitter:description"']) {
    await expect(page.locator(`meta[${tag}]`)).toHaveAttribute('content', summary);
  }
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', await page.title());
});

test("the example is the shop's place_order, shortened: the same function, called by its name, a backend that sends its email, and a link to the shop", async ({
  page,
}) => {
  await page.goto('/');
  const [sql, call, backend] = await page.locator('main .code-panel pre').allInnerTexts();
  const shop = readFileSync(join(process.cwd(), 'projects/shop/unobase/db/functions/R__2_030_orders.sql'), 'utf8');
  for (const part of ['FUNCTION fn.place_order(product_id uuid', 'INSERT INTO public.orders (user_id, product_id', 'ub.send_email_to_user(placed.user_id,']) {
    expect(sql).toContain(part);
    expect(shop).toContain(part);
  }
  await expect(page.getByText('POST /api/rpc/place_order')).toBeVisible();
  expect(call).toContain("client.rpc('place_order', { product_id })");
  // Without these two, the order is saved but its email stays in the database.
  expect(backend).toMatch(/features: \[.*jobs\(\), email\(\)/);
  await expect(page.getByRole('link', { name: 'shop example' })).toHaveAttribute(
    'href',
    'https://github.com/gridatek/unobase/tree/main/projects/shop',
  );
});

test('the twelve homepage features link to their guides and fill every row', async ({ page }) => {
  await page.goto('/');
  const features = page.locator('main ul').filter({ hasText: 'SQL functions as an API' }).getByRole('listitem');
  const guides = await features.getByRole('link').evaluateAll((links) => links.map((link) => link.getAttribute('href')));
  expect(guides).toHaveLength(12);
  expect(new Set(guides).size).toBe(12);
  for (const guide of guides) expect(PAGES).toContain(guide?.split('#')[0]);
  for (const [width, columns] of [[1440, 4], [1024, 3], [820, 2], [390, 1]] as const) {
    await page.setViewportSize({ width, height: 900 });
    const rows = await features.evaluateAll((items) => {
      const counts = new Map<number, number>();
      for (const item of items) {
        const top = item.getBoundingClientRect().top;
        counts.set(top, (counts.get(top) ?? 0) + 1);
      }
      return [...counts.values()];
    });
    expect(rows, `features per row at ${width}px`).toEqual(Array(12 / columns).fill(columns));
  }
});

test('the homepage links to the staging configuration example', async ({ page }) => {
  await page.goto('/');
  const card = page.getByRole('listitem').filter({ hasText: 'Multiple environments' });
  await card.getByRole('link', { name: 'Configure environments' }).click();
  await expect(page).toHaveURL(/\/docs\/get-started\/configuration#environments$/);
  await expect(page.locator('#environments')).toBeInViewport();
  await expect(page.getByText('npx unobase config --env staging', { exact: true })).toBeVisible();
});
