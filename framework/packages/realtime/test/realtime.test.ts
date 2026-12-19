import assert from 'node:assert/strict';
import { test } from 'node:test';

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
