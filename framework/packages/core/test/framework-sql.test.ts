/**
 * The framework's SQL as 1.0 will freeze it (docs/database/migrations.md, "The framework's SQL"): from then on a
 * released migration is never edited, so each one is named after what it creates, and holds only that.
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const SQL = resolve(import.meta.dirname, '../sql');
const REPO = resolve(import.meta.dirname, '../../../..');
const read = (folder: string, file: string) => readFileSync(join(SQL, folder, file), 'utf8');
const files = (folder: string) => readdirSync(join(SQL, folder)).filter((f) => f.endsWith('.sql')).sort();
const migrations = () => files('migrations').sort((a, b) => Number(/^V(\d+)/.exec(a)![1]) - Number(/^V(\d+)/.exec(b)![1]));

/** The tables each migration creates. */
function tables(file: string): string[] {
  return [...read('migrations', file).matchAll(/CREATE TABLE (\w+\.\w+)/g)].map((m) => m[1]!);
}

test('one migration per area, in the order their tables reference each other', () => {
  assert.deepEqual(
    Object.fromEntries(migrations().map((file) => [file, tables(file)])),
    {
      'V1__create_auth.sql': [
        'ub_auth.users',
        'ub_auth.sessions',
        'ub_auth.accounts',
        'ub_auth.verifications',
        'ub_auth.rate_limits',
        'ub_auth.passkeys',
        'ub_auth.two_factors',
      ],
      'V2__create_login_server.sql': [
        'ub_auth.jwks',
        'ub_auth.oauth_clients',
        'ub_auth.oauth_resources',
        'ub_auth.oauth_client_resources',
        'ub_auth.oauth_refresh_tokens',
        'ub_auth.oauth_access_tokens',
        'ub_auth.oauth_consents',
        'ub_auth.oauth_client_assertions',
      ],
      'V3__create_external_auth.sql': ['ub_auth.ended_sessions'],
      'V4__create_roles.sql': ['ub_auth.user_roles'],
      'V5__create_storage.sql': ['ub_storage.files'],
      'V6__create_realtime.sql': ['ub_realtime.events', 'ub_realtime.presence'],
      'V7__create_jobs.sql': ['ub_jobs.jobs', 'ub_jobs.schedules'],
      'V8__create_email.sql': [],
    },
  );
});

test('each table created whole, and no comment frozen in a migration (COMMENT ON is in a repeatable file)', () => {
  for (const file of migrations()) {
    const text = read('migrations', file);
    assert.doesNotMatch(text, /\bALTER TABLE\b/, `${file}: a table is created whole, in its area's migration`);
    assert.doesNotMatch(text, /\bCOMMENT ON\b/, `${file}: a comment goes in a repeatable file, where it can be corrected`);
    assert.doesNotMatch(text, /--/, `${file}: no SQL comment either`);
  }
});

test("no DROP FUNCTION of an older signature: there is no database of an older version's", () => {
  for (const file of files('functions')) {
    assert.doesNotMatch(read('functions', file), /DROP FUNCTION IF EXISTS/, file);
  }
});

test('every doc the framework SQL names exists', () => {
  const missing: string[] = [];
  for (const [folder, file] of [...files('functions').map((f) => ['functions', f]), ...files('migrations').map((f) => ['migrations', f])]) {
    for (const [doc] of read(folder!, file!).matchAll(/docs\/[\w/-]+\.md/g)) {
      if (!existsSync(join(REPO, doc))) missing.push(`${file}: ${doc}`);
    }
  }
  assert.deepEqual(missing, []);
});
