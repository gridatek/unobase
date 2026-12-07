import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ApiError } from '../../core/src/errors.ts';
import { comparePositions, formatPosition, parsePosition } from '../../realtime/src/position.ts';
import { parseChannels } from '../../realtime/src/routes.ts';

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

test('channels: default user, no duplicates, same rule as ub_realtime.publish', () => {
  assert.deepEqual(parseChannels(undefined), ['user']);
  assert.deepEqual(parseChannels(''), ['user']);
  assert.deepEqual(parseChannels('user, project:42,user'), ['user', 'project:42']);
  assert.deepEqual(parseChannels('room:general.v2'), ['room:general.v2']);

  for (const bad of [
    'bad channel',
    'a:',
    ':a',
    'a,,b',
    'x'.repeat(201),
    Array.from({ length: 21 }, (_, i) => `c${i}`).join(','),
  ]) {
    assert.throws(
      () => parseChannels(bad),
      (e: unknown) => e instanceof ApiError && e.status === 400 && e.code === 'invalid_channel',
      bad.slice(0, 40),
    );
  }
});
