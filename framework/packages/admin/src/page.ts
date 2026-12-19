/**
 * The admin frontend (docs/features/admin.md), served at `/admin/` by the backend with the admin feature: its build, in the
 * published package's `app/` (in this repository, `nx build admin-frontend` writes it there). Read once, at start: only
 * those files are served, from memory.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Router } from '@unobase/core/internal';

/** Where the build is: `app/` next to `src/` (this repository) or `dist/` (the package). */
export const APP_DIR = fileURLToPath(new URL('../app/', import.meta.url));

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

interface File {
  body: Uint8Array<ArrayBuffer>;
  type: string;
}

/** The build's files, by their path under `/admin/`; null when there is no build. */
export function readPage(dir = APP_DIR): Map<string, File> | null {
  if (!existsSync(join(dir, 'index.html'))) return null;
  const files = new Map<string, File>();
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(relative(dir, path).split(sep).join('/'), {
      body: new Uint8Array(readFileSync(path)),
      type: TYPES[extname(path)] ?? 'application/octet-stream',
    });
  }
  return files;
}

/**
 * `/admin/`: the page and its files. A path of the page (`/admin/users`) answers index.html, the app shows it; the API
 * (`/admin/api/...`) is not here. Open to all: the page holds no data, the API checks who calls. Its config.json is this
 * backend's, not the build's: the API here (backendUrl empty), the admin page's own client at the login server.
 */
export function pageRoutes(app: Router, files: Map<string, File>, page: { authClientId: string }): void {
  const index = files.get('index.html')!;
  files = new Map(files);
  files.set('config.json', {
    body: new TextEncoder().encode(JSON.stringify({ backendUrl: '', storageUrl: '', authClientId: page.authClientId })),
    type: TYPES['.json']!,
  });
  app.get('/admin', () => new Response(null, { status: 308, headers: { Location: '/admin/' } }));
  app.get('/admin/*', (c, next) => {
    const path = c.req.path.slice('/admin/'.length);
    if (path === 'api' || path.startsWith('api/')) return next();
    const file = files.get(path);
    if (file) {
      // The build's names change with their content (main-<hash>.js): cached for good. Not index.html, nor config.json,
      // written per deployment.
      const hashed = /-[A-Z0-9]{8,}\.(js|css)$/.test(path);
      return new Response(file.body, {
        headers: {
          'Content-Type': file.type,
          'Cache-Control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
        },
      });
    }
    // A file that isn't there: 404. Any other path is a page of the app.
    if (extname(path) !== '') return next();
    return new Response(index.body, { headers: { 'Content-Type': index.type, 'Cache-Control': 'no-cache' } });
  });
}
