/**
 * The auth tables are Better Auth's own (docs/auth/better-auth.md, "Database"): in `ub`, migrated by Flyway, what its own
 * generator makes in an empty database. Upgrading Better Auth: bump its pinned version, run this test, write a framework
 * migration for what it reports. Needs Docker.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { createDriverPool, type DriverSql } from '@unobase/core/internal';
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

/** Every plugin that has tables on: passkeys, two-factor, the login server. */
const EVERYTHING = {
  'auth.passkeys.enabled': 'true',
  'auth.passkeys.rp-id': 'localhost',
  'auth.passkeys.rp-name': 'localhost',
  'auth.two-factor.enabled': 'true',
  'auth.two-factor.issuer': 'localhost',
  'auth.login-server': 'true',
};

/** A database's tables in `ub`: their columns, then their keys and indexes. */
async function tables(sql: DriverSql): Promise<Map<string, string[]>> {
  const rows = await sql<{ name: string; part: string }[]>`
    SELECT table_name AS name, concat_ws(' ', column_name, data_type, column_default, is_nullable) AS part
    FROM information_schema.columns WHERE table_schema = 'ub'
    UNION ALL
    SELECT c.relname, pg_get_constraintdef(k.oid) FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
    WHERE k.connamespace = 'ub'::regnamespace
    UNION ALL
    SELECT tablename, indexdef FROM pg_indexes WHERE schemaname = 'ub'
    ORDER BY 1, 2`;
  const found = new Map<string, string[]>();
  for (const { name, part } of rows) found.set(name, [...(found.get(name) ?? []), part]);
  return found;
}

test("the auth tables are what Better Auth's generator makes, but the end of an app's tokens", async () => {
  await db.owner`CREATE DATABASE generated`;
  const config = loadConfig({
    ...db.env(),
    ...EVERYTHING,
    'db.name': 'generated',
    'db.app-user': db.container.getUsername(),
    'db.app-password': db.container.getPassword(),
  });
  const empty = createDriverPool(config.db);
  try {
    const { options } = createBetterAuth(empty, config, dbFor(db.app), NO_EVENTS);
    await empty.unsafe(await (await getMigrations(options, { throwOnUnsafe: false })).compileMigrations());
    const [ours, generated] = [await tables(db.owner), await tables(empty)];
    // With the session, not after it: docs/auth/login-server.md.
    for (const table of ['oauthRefreshToken', 'oauthAccessToken']) {
      generated.set(table, generated.get(table)!.map((part) => part.replace('ON DELETE SET NULL', 'ON DELETE CASCADE')));
    }
    assert.equal(generated.size, 15);
    for (const [table, parts] of generated) assert.deepEqual(ours.get(table), parts, table);
  } finally {
    await empty.end();
  }
});

test('a missing column is reported', async () => {
  await db.owner`ALTER TABLE ub.session DROP COLUMN "userAgent"`;
  try {
    const auth = createBetterAuth(db.app, loadConfig(db.env()), dbFor(db.app), NO_EVENTS);
    const plan = await getMigrations(auth.options, { throwOnUnsafe: false });
    assert.deepEqual(
      plan.toBeAdded.map((t) => [t.table, Object.keys(t.fields)]),
      [['session', ['userAgent']]],
    );
  } finally {
    await db.owner`ALTER TABLE ub.session ADD COLUMN "userAgent" text`;
  }
});
