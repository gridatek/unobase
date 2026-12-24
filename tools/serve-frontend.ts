/**
 * Serves a built frontend (CI, the E2E jobs): its files, index.html for the app's own paths, and config.json from
 * BACKEND_URL, STORAGE_URL and AUTH_CLIENT_ID (docs/deploy/README.md). With PROXY_URL, it also forwards the
 * backend's paths there, WebSocket too, as the Angular dev server does (proxy.conf.json): the backend on the same
 * origin. PROXY_ADMIN=true: /admin too, the backend's admin page, for a frontend without an /admin of its own.
 *
 *   node tools/serve-frontend.ts <folder> <port>
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { extname, join, normalize, resolve } from 'node:path';

const [folder, port] = process.argv.slice(2);
if (!folder || !port) {
  console.error('Usage: node tools/serve-frontend.ts <folder> <port>');
  process.exit(2);
}
const root = resolve(folder);
const config = JSON.stringify({
  backendUrl: process.env['BACKEND_URL'] ?? '',
  storageUrl: process.env['STORAGE_URL'] ?? '',
  authClientId: process.env['AUTH_CLIENT_ID'] ?? '',
});
const proxy = process.env['PROXY_URL'] ? new URL(process.env['PROXY_URL']) : null;
const BACKEND_PATHS = /^\/(api\/auth|rpc|storage|custom|realtime|docs|actuator)(\/|$)|^\/openapi\.json$/;
const ADMIN_PATHS = /^\/admin(\/|$)/;
const isBackend = (path: string) =>
  BACKEND_PATHS.test(path) || (process.env['PROXY_ADMIN'] === 'true' && ADMIN_PATHS.test(path));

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

const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
  if (proxy && isBackend(path)) {
    const forwarded = request(
      { host: proxy.hostname, port: proxy.port, method: req.method, path: req.url, headers: req.headers },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      },
    );
    forwarded.on('error', () => res.writeHead(502).end());
    req.pipe(forwarded);
    return;
  }
  if (path === '/config.json') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(config);
    return;
  }
  let file = join(root, normalize(path));
  // A path of the app (no file there): index.html, which routes it.
  if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) file = join(root, 'index.html');
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
});

// WebSocket (/realtime/socket): the upgrade request as it came, then both ways.
server.on('upgrade', (req, socket, head) => {
  if (!proxy) {
    socket.destroy();
    return;
  }
  const backend = connect(Number(proxy.port), proxy.hostname, () => {
    const headers = Object.entries(req.headers).map(([key, value]) => `${key}: ${value}`);
    backend.write([`${req.method} ${req.url} HTTP/1.1`, ...headers, '', ''].join('\r\n'));
    backend.write(head);
    socket.pipe(backend).pipe(socket);
  });
  backend.on('error', () => socket.destroy());
  socket.on('error', () => backend.destroy());
});

server.listen(Number(port), () =>
  console.log(
    `Serving ${root} at http://localhost:${port}, config.json ${config}, backend ${proxy ?? 'not forwarded'}`,
  ),
);
