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
  // Better Auth's are written by its generator: lowercase, each name quoted.
  return [...read('migrations', file).matchAll(/create table (\S+)/gi)].map((m) => m[1]!.replaceAll('"', ''));
}

test('one migration per area, in the order their tables reference each other', () => {
  assert.deepEqual(
    Object.fromEntries(migrations().map((file) => [file, tables(file)])),
    {
      'V1__create_auth.sql': ['ub.users', 'ub.sessions', 'ub.accounts', 'ub.verifications', 'ub.passkeys', 'ub.two_factors', 'ub.rate_limits'],
      'V2__create_login_server.sql': [
        'ub.jwks',
        'ub.oauth_clients',
        'ub.oauth_resources',
        'ub.oauth_client_resources',
        'ub.oauth_refresh_tokens',
        'ub.oauth_access_tokens',
        'ub.oauth_consents',
        'ub.oauth_client_assertions',
      ],
      'V3__create_external_auth.sql': ['ub.ended_sessions'],
      'V4__create_storage.sql': ['ub.files', 'ub.deleted_files'],
      'V5__create_realtime.sql': ['ub.events', 'ub.presence'],
      'V6__create_jobs.sql': ['ub.jobs', 'ub.schedules'],
    },
  );
});

test('each table created whole, and no comment frozen in a migration (COMMENT ON is in a repeatable file)', () => {
  for (const file of migrations()) {
    const text = read('migrations', file);
    assert.doesNotMatch(text, /\balter table\b/i, `${file}: a table is created whole, in its area's migration`);
    assert.doesNotMatch(text, /\bCOMMENT ON\b/, `${file}: a comment goes in a repeatable file, where it can be corrected`);
    assert.doesNotMatch(text, /--/, `${file}: no SQL comment either`);
  }
});

test("nothing for a function's older version: no DROP FUNCTION before it (the examples' too), no second signature, of a hook either", () => {
  for (const file of files('functions')) {
    assert.doesNotMatch(read('functions', file), /DROP FUNCTION/, file);
  }
  for (const project of readdirSync(join(REPO, 'projects'))) {
    const folder = join(REPO, 'projects', project, 'unobase', 'db', 'functions');
    for (const file of existsSync(folder) ? readdirSync(folder) : []) {
      assert.doesNotMatch(readFileSync(join(folder, file), 'utf8'), /DROP FUNCTION/, `${project}: ${file}`);
    }
  }
  const sql = files('functions').map((file) => read('functions', file)).join('\n');
  const twice = (names: string[]) => names.filter((name, i) => names.indexOf(name) !== i);
  assert.deepEqual(twice([...sql.matchAll(/^CREATE OR REPLACE FUNCTION ([\w.]+)/gm)].map((m) => m[1]!)), []);
  assert.deepEqual(twice([...sql.matchAll(/to_regprocedure\('([\w.]+)\(/g)].map((m) => m[1]!)), []);
});

test('one way to check a login or a role, in the SQL of the framework, the examples and the docs', () => {
  const found: string[] = [];
  const under = (folder: string, extension: string) =>
    readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith(extension)).map((f) => join(folder, f));
  const all = [
    ...under(SQL, '.sql').filter((f) => !f.endsWith('auth_user_id.sql')), // where ub.is_authenticated() is written
    ...readdirSync(join(REPO, 'projects')).map((p) => join(REPO, 'projects', p, 'unobase', 'db')).filter((db) => existsSync(db)).flatMap((db) => under(db, '.sql')),
    ...under(join(REPO, 'docs'), '.md'),
  ];
  for (const file of all) {
    const text = readFileSync(file, 'utf8');
    // ub.is_authenticated(), ub.is_anonymous(); PERFORM ub.has_role_or_throw('admin').
    for (const [old] of text.matchAll(/ub\.user_id\(\) IS (?:NOT )?NULL|IF NOT ub\.has_role\([^)]*\)(?: THEN|`)/g)) found.push(`${file}: ${old}`);
  }
  assert.deepEqual(found, []);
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
