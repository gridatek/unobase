/**
 * Prepares the build (dist/website/browser) for Cloudflare Pages, after `nx build website`:
 *
 * - each page as a file, `docs/quick-start.html` for `docs/quick-start/index.html`: Pages serves a folder's
 *   index.html only behind a redirect to the address with a trailing slash (/docs/quick-start/), where the site's
 *   links, canonical URLs and sitemap have none; a page as a file is served at its address as it is;
 * - the 404 page as 404.html, which Pages serves for any address the site doesn't have.
 *
 * Run again on a build it already prepared, it changes nothing.
 *
 *   node website/tools/pages.ts [dist/website/browser]
 */
import { copyFileSync, existsSync, readdirSync, renameSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2] ?? join('dist', 'website', 'browser');
if (!existsSync(join(root, 'index.html'))) throw new Error(`${root}: no index.html; build the website first`);

/** Every folder under `dir` with an index.html: the pages other than the home page. */
function pageFolders(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const folder = join(dir, entry.name);
      return [...pageFolders(folder), ...(existsSync(join(folder, 'index.html')) ? [folder] : [])];
    });
}

const notFound = [join(root, 'not-found', 'index.html'), join(root, 'not-found.html')].find((file) => existsSync(file));
if (!notFound) throw new Error(`${root}: no not-found page`);
copyFileSync(notFound, join(root, '404.html'));
const folders = pageFolders(root);
for (const folder of folders) {
  renameSync(join(folder, 'index.html'), `${folder}.html`);
  if (readdirSync(folder).length === 0) rmdirSync(folder);
}
console.log(`${root}: ${folders.length} pages as files, and 404.html`);
