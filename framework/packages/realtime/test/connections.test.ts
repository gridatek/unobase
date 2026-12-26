import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';

import type { CurrentUser, Db, UnobaseConfig } from '@unobase/core';
import type { FoundSession } from '@unobase/core/internal';
import WebSocket from 'ws';

import { Connections } from '../src/connections.ts';
import type { ChannelRules } from '../src/rules.ts';
import type { SavedMessages } from '../src/saved.ts';

/** No channel is joined here: nothing asks them. */
const NO_RULES = {} as ChannelRules;
const NO_MESSAGES = {} as SavedMessages;
const CONFIG = { auth: { cookieName: 'session' } } as UnobaseConfig;
const FOUND: FoundSession = { user: { id: '1' } as CurrentUser, twoFactor: false, twoFactorMissing: false, tokenRoles: null };
/** None of PostgreSQL's part: no relay, no presence. */
const NO_DB = { sql: Object.assign(async () => [], { listen: async () => ({ unlisten: async () => {} }) }) } as unknown as Db;

test("a socket whose messages wait (a slow database) isn't read further: the rest stays with the client", async () => {
  const COUNT = 4000;
  let found!: (session: FoundSession) => void;
  const session = new Promise<FoundSession>((resolve) => (found = resolve));
  const connections = new Connections({} as Db, { session: () => session }, CONFIG, NO_RULES, NO_MESSAGES);
  const server = createServer().listen(0);
  connections.attach(server);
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
    const message = JSON.stringify({ type: 'unknown', padding: 'x'.repeat(15_000) });
    for (let i = 0; i < COUNT; i++) ws.send(message);
    await wait(1000);
    assert.ok(connection.bytesRead < 5_000_000, `${connection.bytesRead} bytes read`);

    // Then all of them are read and answered: `ready`, and an error each.
    found(FOUND);
    for (let i = 0; i < 200 && answers <= COUNT; i++) await wait(50);
    assert.deepEqual([answers, ws.readyState], [COUNT + 1, WebSocket.OPEN]);
  } finally {
    ws.terminate();
    await connections.stop();
    server.close();
  }
});

test('a round of checks at a time, when one lasts longer than the time between them (many sockets, a slow database)', async () => {
  let slow = false;
  let checking = 0;
  let most = 0;
  let checks = 0;
  const session = async () => {
    if (!slow) return FOUND;
    most = Math.max(most, ++checking);
    await wait(100);
    checking--;
    checks++;
    return FOUND;
  };
  const connections = new Connections(NO_DB, { session }, CONFIG, NO_RULES, NO_MESSAGES, { checkMs: 20 });
  const server = createServer().listen(0);
  connections.attach(server);
  await once(server, 'listening');
  const ws = new WebSocket(`ws://localhost:${(server.address() as AddressInfo).port}/api/realtime/socket`);
  try {
    await once(ws, 'open');
    ws.send(JSON.stringify({ type: 'auth', token: 'token' }));
    await once(ws, 'message');
    slow = true;
    await connections.start();
    await wait(600);
    assert.ok(checks >= 3, `${checks} checks`);
    assert.equal(most, 1);
  } finally {
    ws.terminate();
    await connections.stop();
    server.close();
  }
});

test('no login in time: closed, but a visitor of the public channels', async () => {
  const rules = { forVisitors: true } as ChannelRules;
  const connections = new Connections(NO_DB, { session: async () => null }, CONFIG, rules, NO_MESSAGES, { authMs: 100 });
  const server = createServer().listen(0);
  connections.attach(server);
  await once(server, 'listening');
  const url = `ws://localhost:${(server.address() as AddressInfo).port}/api/realtime/socket`;
  const [silent, visitor] = [new WebSocket(url), new WebSocket(url)];
  try {
    visitor.on('open', () => visitor.send(JSON.stringify({ type: 'auth' })));
    const [code] = await once(silent, 'close');
    await wait(100);
    assert.deepEqual([code, visitor.readyState], [4401, WebSocket.OPEN]);
  } finally {
    visitor.terminate();
    await connections.stop();
    server.close();
  }
});

test("an app that doesn't answer (a phone asleep) doesn't hold up the backend's stop", { timeout: 10_000 }, async () => {
  const connections = new Connections(NO_DB, { session: async () => FOUND }, CONFIG, NO_RULES, NO_MESSAGES);
  const server = createServer().listen(0);
  connections.attach(server);
  await once(server, 'listening');
  const ws = new WebSocket(`ws://localhost:${(server.address() as AddressInfo).port}/api/realtime/socket`);
  try {
    await once(ws, 'open');
    ws.pause();
    const start = Date.now();
    await connections.stop();
    assert.ok(Date.now() - start < 5000, `${Date.now() - start} ms`);
  } finally {
    ws.terminate();
    server.close();
  }
});
