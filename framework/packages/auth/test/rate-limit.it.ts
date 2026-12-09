/**
 * The login server's limits per address (docs/auth/login-server.md, "Limits per address"): as settings, per endpoint, and
 * counted per browser address, the connection's or, behind a proxy, the header it names (backend.client-address-header).
 * On a real server and PostgreSQL migrated by Flyway with the demo's db/ folder. Needs Docker.
 */
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { after, before, test } from 'node:test';

import { type Database, type RunningServer, start, startDatabase } from '@unobase/testing';

let db: Database;
let direct: RunningServer;
let proxied: RunningServer;

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as { port: number };
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** A login server with its limits on, and these settings. */
async function loginServer(settings: Record<string, string>): Promise<RunningServer> {
  const port = await freePort();
  return start({
    env: {
      ...db.env(),
      'backend.port': String(port),
      'backend.url': `http://localhost:${port}`,
      'auth.login-server': 'true',
      'auth.rate-limit.enabled': 'true',
      'auth.rate-limit.authorize': '2',
      'auth.rate-limit.token': '1',
      'auth.rate-limit.userinfo': '60',
      ...settings,
    },
    handleSignals: false,
  });
}

before(async () => {
  db = await startDatabase();
  direct = await loginServer({});
  proxied = await loginServer({ 'backend.client-address-header': 'X-Real-IP' });
});

after(async () => {
  await direct?.close();
  await proxied?.close();
  await db?.stop();
});

/** An app's login, as a browser opens it (the client needn't exist: the limit comes first). */
const authorize = (server: RunningServer, headers: Record<string, string> = {}) =>
  fetch(`http://localhost:${server.port}/auth/oauth2/authorize?client_id=nobody&response_type=code`, {
    headers,
    redirect: 'manual',
  }).then((response) => response.status);

test("each endpoint's limit is a setting: auth.rate-limit.authorize, auth.rate-limit.token", async () => {
  assert.notEqual(await authorize(direct), 429);
  assert.notEqual(await authorize(direct), 429);
  assert.equal(await authorize(direct), 429);

  const token = () =>
    fetch(`http://localhost:${direct.port}/auth/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=authorization_code&code=nothing&client_id=nobody',
    }).then((response) => response.status);
  assert.notEqual(await token(), 429);
  assert.equal(await token(), 429);
});

test("without backend.client-address-header: the connection's address, whatever the browser sends", async () => {
  // Over the limit (the test above): a made-up X-Forwarded-For doesn't open a new count.
  assert.equal(await authorize(direct, { 'X-Forwarded-For': '203.0.113.7' }), 429);
  assert.equal(await authorize(direct, { 'X-Unobase-Client-Address': '203.0.113.8' }), 429);
});

test('behind a proxy: counted per the address in the header it names, each browser its own count', async () => {
  const from = (address: string) => authorize(proxied, { 'X-Real-IP': address });
  assert.notEqual(await from('198.51.100.1'), 429);
  assert.notEqual(await from('198.51.100.1'), 429);
  assert.equal(await from('198.51.100.1'), 429);
  // Another browser behind the same proxy (the same connection's address): its own count.
  assert.notEqual(await from('198.51.100.2'), 429);
});

test("a request without the proxy's header: counted per the connection's address, not with every other", async () => {
  // The backend reached without its proxy, or a proxy that doesn't set it: each connection's address its own count.
  const fromLocal = (localAddress: string, headers: Record<string, string> = {}) =>
    new Promise<number>((resolve, reject) => {
      const request = httpRequest(
        {
          host: '127.0.0.1',
          port: proxied.port,
          path: '/auth/oauth2/authorize?client_id=nobody&response_type=code',
          localAddress,
          headers,
        },
        (response) => {
          response.resume();
          resolve(response.statusCode!);
        },
      );
      request.on('error', reject);
      request.end();
    });
  assert.notEqual(await fromLocal('127.0.0.1'), 429);
  assert.notEqual(await fromLocal('127.0.0.1', { 'X-Real-IP': '' }), 429);
  assert.equal(await fromLocal('127.0.0.1'), 429);
  // Another address, without the header either: its own count, not the one above.
  assert.notEqual(await fromLocal('127.0.0.2'), 429);
});
