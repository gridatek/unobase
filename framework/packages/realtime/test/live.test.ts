import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';

import type { CurrentUser, Db, UnobaseConfig } from '@unobase/core';
import type { FoundSession } from '@unobase/core/internal';
import WebSocket from 'ws';

import { LiveHub } from '../src/live.ts';
import type { ChannelRules } from '../src/rules.ts';

/** No channel is joined here: nothing asks them. */
const NO_RULES = {} as ChannelRules;

test("a socket whose messages wait (a slow database) isn't read further: the rest stays with the client", async () => {
  const COUNT = 4000;
  let found!: (session: FoundSession) => void;
  const session = new Promise<FoundSession>((resolve) => (found = resolve));
  const hub = new LiveHub({} as Db, { session: () => session }, { auth: { cookieName: 'session' } } as UnobaseConfig, NO_RULES);
  const server = createServer().listen(0);
  hub.attach(server);
  let connection!: Socket;
  server.on('connection', (socket) => (connection = socket));
  await once(server, 'listening');
  const ws = new WebSocket(`ws://localhost:${(server.address() as AddressInfo).port}/api/realtime/socket`);
  try {
    let answers = 0;
    ws.on('message', () => answers++);
    await once(ws, 'open');
    ws.send(JSON.stringify({ type: 'auth', token: 'token' })); // waits for the session
    // 60 MB.
    const ping = JSON.stringify({ type: 'ping', padding: 'x'.repeat(15_000) });
    for (let i = 0; i < COUNT; i++) ws.send(ping);
    await wait(1000);
    assert.ok(connection.bytesRead < 5_000_000, `${connection.bytesRead} bytes read`);

    // Then all of them are read and answered: `ready`, and a pong or `rate_limited` each.
    found({ user: { id: '1' } as CurrentUser, twoFactor: false, twoFactorMissing: false, tokenRoles: null });
    for (let i = 0; i < 200 && answers <= COUNT; i++) await wait(50);
    assert.deepEqual([answers, ws.readyState], [COUNT + 1, WebSocket.OPEN]);
  } finally {
    ws.terminate();
    await hub.stop();
    server.close();
  }
});

test('a round of checks at a time, when one lasts longer than the time between them (many sockets, a slow database)', async () => {
  const found: FoundSession = { user: { id: '1' } as CurrentUser, twoFactor: false, twoFactorMissing: false, tokenRoles: null };
  let slow = false;
  let checking = 0;
  let most = 0;
  let checks = 0;
  const session = async () => {
    if (!slow) return found;
    most = Math.max(most, ++checking);
    await wait(100);
    checking--;
    checks++;
    return found;
  };
  // None of PostgreSQL's part: no relay, no presence.
  const db = { sql: Object.assign(async () => [], { listen: async () => ({ unlisten: async () => {} }) }) } as unknown as Db;
  const hub = new LiveHub(db, { session }, { auth: { cookieName: 'session' } } as UnobaseConfig, NO_RULES, { checkMs: 20 });
  const server = createServer().listen(0);
  hub.attach(server);
  await once(server, 'listening');
  const ws = new WebSocket(`ws://localhost:${(server.address() as AddressInfo).port}/api/realtime/socket`);
  try {
    await once(ws, 'open');
    ws.send(JSON.stringify({ type: 'auth', token: 'token' }));
    await once(ws, 'message');
    slow = true;
    await hub.start();
    await wait(600);
    assert.ok(checks >= 3, `${checks} checks`);
    assert.equal(most, 1);
  } finally {
    ws.terminate();
    await hub.stop();
    server.close();
  }
});
