import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Db } from '@unobase/core';

import { RealtimeHub } from '../../realtime/src/hub.ts';
import { comparePositions, formatPosition, parsePosition } from '../../realtime/src/position.ts';

test('positions are <tx>-<id>-<unix seconds>, ordered by (tx, id)', () => {
  const id = formatPosition({ tx: 7301n, id: 118n }, 1_764_930_000_500);
  assert.equal(id, '7301-118-1764930000');
  assert.deepEqual(parsePosition(id), {
    position: { tx: 7301n, id: 118n },
    sentAt: 1_764_930_000,
  });

  // xid8 values above 2^53 survive (BigInt).
  assert.equal(parsePosition('18446744073709551615-1-0')!.position.tx, 18446744073709551615n);

  for (const bad of [undefined, null, '', 'abc', '1-2', '1-2-3-4', '-1-2-3', '1.5-2-3']) {
    assert.equal(parsePosition(bad), null, String(bad));
  }

  assert.ok(comparePositions({ tx: 1n, id: 9n }, { tx: 2n, id: 1n }) < 0, 'tx first');
  assert.ok(comparePositions({ tx: 2n, id: 2n }, { tx: 2n, id: 1n }) > 0);
  assert.equal(comparePositions({ tx: 2n, id: 1n }, { tx: 2n, id: 1n }), 0);
});

test('a database restored while the backend runs: the streams ahead of it start again, and its new events arrive', async () => {
  let xmin = 5000n;
  let events: { tx: string; id: string; channel: string; event: string; payload: null }[] = [];
  let reconnected!: () => void;
  // The few queries of the hub: the snapshot's xmin, and the events after a position.
  const db = {
    sql: Object.assign(
      async ([text]: TemplateStringsArray) => [text!.includes('to_regclass') ? { ok: true } : { xmin: String(xmin) }],
      {
        listen: async (_channel: string, _notified: () => void, listening: () => void) => {
          reconnected = listening;
          return { unlisten: async () => {} };
        },
      },
    ),
    asSystem: async (work: (sql: unknown) => Promise<unknown>) =>
      work(async (_text: TemplateStringsArray, tx = '0') => events.filter((event) => BigInt(event.tx) > BigInt(tx))),
  } as unknown as Db;
  const hub = new RealtimeHub(db, { retentionHours: 24 });
  await hub.start();
  const subscribe = async () => {
    const stream = { closed: false, received: [] as string[] };
    const subscriber = {
      channels: new Set(['room:a']),
      tokenHash: '',
      deliver: (event: { event: string }) => void stream.received.push(event.event),
      drained: async () => {},
      close: () => {
        stream.closed = true;
        hub.unsubscribe(subscriber);
      },
    };
    await hub.subscribe(subscriber, null);
    return stream;
  };
  try {
    const before = await subscribe();
    reconnected();
    await hub.wake();
    assert.equal(before.closed, false, 'the same database');

    xmin = 3000n;
    reconnected();
    await hub.wake();
    assert.equal(before.closed, true);

    const after = await subscribe();
    events = [{ tx: '3001', id: '1', channel: 'room:a', event: 'new', payload: null }];
    await hub.wake();
    assert.deepEqual([after.closed, after.received], [false, ['new']]);
  } finally {
    await hub.stop();
  }
});
