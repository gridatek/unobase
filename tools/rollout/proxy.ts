/** Test-only proxy. Rotate HTTP traffic and put each new WebSocket on the oldest live copy. */
import { readFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';

// The controller replaces this file atomically. Slot 2 simulates a stale routing decision.
const routes = () => readFileSync('/tmp/routes', 'utf8').trim().split(' ');
let next = 0;
const proxy = createServer((req, res) => {
  if (req.url === '/ready') return void res.end('ready');
  const slot = Number(req.headers['x-test-slot'] ?? next++ % 2);
  const target = routes()[slot];
  const upstream = request({
    hostname: target, port: 3000, path: req.url, method: req.method, agent: false,
    headers: { ...req.headers, connection: 'close' },
  }, (reply) => {
    res.writeHead(reply.statusCode!, { ...reply.headers, 'x-copy': target });
    reply.pipe(res);
  });
  upstream.on('error', () => res.writeHead(502).end());
  req.pipe(upstream);
});
proxy.on('upgrade', (req, socket, head) => {
  const upstream = connect(3000, routes()[0]!, () => {
    const headers = Object.entries(req.headers).map(([name, value]) => `${name}: ${value}`);
    upstream.write([`GET ${req.url} HTTP/1.1`, ...headers, '', ''].join('\r\n'));
    upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  socket.on('error', () => upstream.destroy());
  upstream.on('error', () => socket.destroy());
  socket.on('close', () => upstream.destroy());
  upstream.on('close', () => socket.destroy());
});
proxy.listen(3000);
