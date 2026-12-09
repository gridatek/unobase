import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Docs } from '../docs/docs';
import { SITE } from './seo';

let checked: Promise<void> | undefined;

/**
 * Fails the build when website/public/sitemap.xml doesn't list exactly the site's pages (the home page and every
 * doc): a doc added or removed changes it too. Run while prerendering (the build run from the repository's root),
 * once.
 */
export function checkSitemap(docs: Docs): Promise<void> {
  checked ??= (async () => {
    const file = join(process.cwd(), 'website', 'public', 'sitemap.xml');
    const listed = [...readFileSync(file, 'utf8').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    const pages = ['/', ...docs.pages.map((page) => page.route)].map((route) => SITE.url + route);
    const problems = [
      ...pages.filter((url) => !listed.includes(url)).map((url) => `  ${url}: a page, not in the sitemap`),
      ...listed.filter((url) => !pages.includes(url)).map((url) => `  ${url}: in the sitemap, not a page`),
    ];
    if (problems.length) throw new Error(`website/public/sitemap.xml:\n${problems.join('\n')}`);
  })();
  return checked;
}
