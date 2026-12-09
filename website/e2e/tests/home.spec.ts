import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from './pages';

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
    const text = block.replace(/\s+/g, ' ');
    expect(text, text).toMatch(/mkdir unobase && cd unobase .*npx unobase init/);
  }
});
