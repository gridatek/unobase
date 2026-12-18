/**
 * The built website served as Cloudflare Pages serves it, for the tests: /docs/x is docs/x.html; /docs/x/ and
 * /docs/x.html redirect (308) to /docs/x; another address is 404.html, with a 404.
 *
 *   node website/e2e/serve.ts dist/website/browser 4310
 */
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';

const [root = 'dist/website/browser', port = '4310'] = process.argv.slice(2);
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml',
  '.txt': 'text/plain',
};

const isFile = async (path: string) => (await stat(path).catch(() => null))?.isFile() ?? false;

createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const path = normalize(decodeURIComponent(url.pathname)).replace(/\\/g, '/');
  const redirect = (to: string) => response.writeHead(308, { location: to + url.search }).end();
  if (path !== '/' && path.endsWith('/')) return redirect(path.slice(0, -1));
  if (path.endsWith('.html')) return redirect(path === '/index.html' ? '/' : path.slice(0, -'.html'.length));
  const candidates = path === '/' ? ['index.html'] : [path.slice(1), `${path.slice(1)}.html`];
  for (const candidate of candidates) {
    const file = join(root, candidate);
    if (await isFile(file)) {
      response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
      return response.end(await readFile(file));
    }
  }
  response.writeHead(404, { 'content-type': TYPES['.html'] });
  return response.end(await readFile(join(root, '404.html')));
}).listen(Number(port), () => console.log(`http://localhost:${port}`));
