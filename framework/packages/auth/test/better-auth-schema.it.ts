/**
 * The auth tables are ours (framework/packages/core/sql/migrations V1 and V7) and Better Auth's at once (docs/auth/better-auth.md,
 * "Database"): Better Auth's migration planner, run read-only against a database migrated by Flyway, must have nothing
 * to create or add. Upgrading Better Auth: bump its pinned version, run this test, write a framework migration for
 * what it reports. Needs Docker.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { getMigrations } from 'better-auth/db/migration';

import { type Database, startDatabase } from '@unobase/testing';

import { createBetterAuth } from '../../auth/src/better-auth.ts';
import { dbFor } from '../../core/src/db.ts';
import { loadConfig } from '../../core/src/config.ts';

let db: Database;
const NO_EVENTS = {
  loggedOut: () => {},
  userDelete: async () => async () => {},
  consentWithdrawn: async () => {},
};

before(async () => {
  db = await startDatabase();
});

after(async () => {
  await db?.stop();
});

test('ub has every table and column Better Auth expects', async () => {
  // Every plugin that has tables on: passkeys, two-factor, the login server.
  const auth = createBetterAuth(
    db.app,
    loadConfig({
      ...db.env(),
      'auth.passkeys.enabled': 'true',
      'auth.passkeys.rp-id': 'localhost',
      'auth.passkeys.rp-name': 'localhost',
      'auth.two-factor.enabled': 'true',
      'auth.two-factor.issuer': 'localhost',
      'auth.login-server': 'true',
    }),
    dbFor(db.app),
    NO_EVENTS,
  );
  const plan = await getMigrations(auth.options, { throwOnUnsafe: false });
  assert.deepEqual(
    [
      ...plan.toBeCreated.map((t) => `create ub.${t.table}`),
      ...plan.toBeAdded.map((t) => `add ub.${t.table} (${Object.keys(t.fields).join(', ')})`),
    ],
    [],
  );
});

test('a missing column is reported', async () => {
  await db.owner`ALTER TABLE ub.sessions DROP COLUMN user_agent`;
  try {
    const auth = createBetterAuth(db.app, loadConfig(db.env()), dbFor(db.app), NO_EVENTS);
    const plan = await getMigrations(auth.options, { throwOnUnsafe: false });
    assert.deepEqual(
      plan.toBeAdded.map((t) => [t.table, Object.keys(t.fields)]),
      [['sessions', ['user_agent']]],
    );
  } finally {
    await db.owner`ALTER TABLE ub.sessions ADD COLUMN user_agent text`;
  }
});
