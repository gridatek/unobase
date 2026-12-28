import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Db } from '@unobase/core';

import { Presence } from '../src/presence.ts';

test('tracking again waits for the previous removal on this connection only', async () => {
  const remove = Promise.withResolvers<void>();
  const db = { sql: async ([query]: TemplateStringsArray) => {
    if (query.includes('DELETE')) await remove.promise;
    return [];
  } } as unknown as Db;
  const events: string[] = [];
  const presence = new Presence(db, {
    changed: (_, joins, leaves) => events.push(joins[0]?.key ?? '-' + leaves[0]!.key),
    relay: async () => {},
  });
  const show = (key: string) => presence.show('room', { key, user: 'alice', state: {} }, () => true);
  await show('a');
  presence.hide('room', 'a');
  const again = show('a');
  await show('b');
  remove.resolve();
  await again;
  assert.deepEqual(events, ['a', 'b', '-a', 'a']);
});
