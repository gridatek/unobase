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
