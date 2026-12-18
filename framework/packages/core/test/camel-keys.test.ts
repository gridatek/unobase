import assert from 'node:assert/strict';
import { test } from 'node:test';

import { camelKeys } from '../../core/src/internal.ts';

test("camelKeys: each row's own column names in camelCase, their values as they are", () => {
  const created = new Date('2026-12-18T10:00:00Z');
  const rows = [
    {
      id: 'u1',
      email_verified: true,
      two_factor_enabled: false,
      created_at: created,
      last_seen_at: null,
      size: 42,
      // jsonb is data: its keys stay as written, at any depth.
      roles: [{ role: 'admin', app_name: 'shop' }],
      payload: { some_key: 1 },
    },
  ];
  assert.deepEqual(camelKeys(rows), [
    {
      id: 'u1',
      emailVerified: true,
      twoFactorEnabled: false,
      createdAt: created,
      lastSeenAt: null,
      size: 42,
      roles: [{ role: 'admin', app_name: 'shop' }],
      payload: { some_key: 1 },
    },
  ]);
  assert.equal(
    (camelKeys(rows)[0] as { createdAt: Date }).createdAt,
    created,
    'the same Date, not a copy',
  );
  assert.deepEqual(camelKeys([]), []);
});
