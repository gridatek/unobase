import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';

import { Context } from '../src/http/context.ts';
import { sendResponse } from '../src/http/node.ts';
import { type SSEStream, streamSSE } from '../src/http/sse.ts';

const context = () => new Context(new Request('http://localhost/'), 1024);

test('a write lasts until the client has read it', async () => {
  let written = 0;
  const response = streamSSE(context(), async (stream) => {
    for (const text of ['one', 'two', 'three']) {
      await stream.write(text);
      written++;
    }
  });
  await wait(10);
  assert.equal(written, 0, 'nobody read anything yet');
  const reader = response.body!.getReader();
  const read = async () => new TextDecoder().decode((await reader.read()).value);
  assert.equal(await read(), 'one');
  await wait(10);
  assert.equal(written, 1);
  assert.deepEqual([await read(), await read()], ['two', 'three']);
  assert.equal((await reader.read()).done, true);
});

test('a client that goes away, or a stream that ends, stops the write in progress', async () => {
  for (const end of ['cancel', 'close'] as const) {
    let stream!: SSEStream;
    let stopped = false;
    const response = streamSSE(context(), async (opened) => {
      stream = opened;
      await stream.write('never read');
      stopped = true;
    });
    await wait(10);
    assert.equal(stopped, false);
    if (end === 'cancel') await response.body!.cancel();
    else await stream.close();
    await wait(10);
    assert.equal(stopped, true, end);
  }
});

test("abort() breaks the connection of a client that doesn't read, which would never see an end", async () => {
  let stream!: SSEStream;
  let res!: ServerResponse;
  const server = createServer((_, response) => {
    res = response;
    void sendResponse(
      response,
      streamSSE(context(), async (opened) => {
        stream = opened;
        // More than the connection holds on the way, and no more: a write that doesn't wait would fill the memory.
        for (let i = 0; i < 64; i++) await stream.write('x'.repeat(1024 * 1024));
      }),
    );
  }).listen(0);
  await once(server, 'listening');
  const client = connect((server.address() as AddressInfo).port).pause();
  client.on('error', () => {});
  client.write('GET / HTTP/1.1\r\nHost: localhost\r\n\r\n');
  try {
    for (let i = 0; i < 100 && !res?.writableNeedDrain; i++) await wait(20);
    await wait(100);
    assert.equal(res.writableNeedDrain, true, 'the client is behind');
    const closed = once(res, 'close', { signal: AbortSignal.timeout(2000) });
    stream.abort();
    await closed;
  } finally {
    client.destroy();
    server.closeAllConnections();
    server.close();
  }
});
