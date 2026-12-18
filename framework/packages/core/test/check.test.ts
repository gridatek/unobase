import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type AppliedMigration, compareWithHistory, createdFunctions } from '../../core/src/migrations/check.ts';
import type { Script } from '../../core/src/migrations/scripts.ts';

const v = (version: string, description: string, checksum: number): Script => ({
  kind: 'versioned',
  version,
  description,
  script: `V${version.replaceAll('.', '_')}__${description.replaceAll(' ', '_')}.sql`,
  path: '',
  checksum,
});
const r = (description: string, checksum: number): Script => ({
  kind: 'repeatable',
  version: null,
  description,
  script: `R__${description.replaceAll(' ', '_')}.sql`,
  path: '',
  checksum,
});

let rank = 0;
const applied = (script: Script, overrides: Partial<AppliedMigration> = {}): AppliedMigration => ({
  installed_rank: ++rank,
  version: script.version,
  description: script.description,
  type: 'SQL',
  script: script.script,
  checksum: script.checksum,
  success: true,
  ...overrides,
});
/** Flyway's own entry when it created the schema. */
const schemaRow: AppliedMigration = {
  installed_rank: 0,
  version: '0',
  description: '<< Flyway Schema Creation >>',
  type: 'SCHEMA',
  script: '"protected"',
  checksum: null,
  success: true,
};

const V1 = v('1', 'create auth', 11);
const V2 = v('2', 'create projects', 22);
const HELLO = r('hello', 33);

test('up to date: no problems', () => {
  assert.deepEqual(
    compareWithHistory([V1, V2, HELLO], [schemaRow, applied(V1), applied(V2), applied(HELLO)]),
    [],
  );
});

test('pending versioned migration', () => {
  assert.deepEqual(compareWithHistory([V1, V2], [applied(V1)]), ['V2__create_projects.sql: pending migration (not applied yet)']);
});

test('pending migration below the latest applied one (out of order) is reported too', () => {
  const problems = compareWithHistory([V1, V2], [applied(V2)]);
  assert.deepEqual(problems, ['V1__create_auth.sql: pending migration (not applied yet)']);
});

test('applied migration edited afterwards', () => {
  const [problem] = compareWithHistory([v('1', 'create auth', 99)], [applied(V1)]);
  assert.match(problem!, /^V1__create_auth\.sql: changed after it was applied \(checksum 11 in the database, 99 locally\)/);
});

test('applied migration renamed afterwards', () => {
  assert.deepEqual(compareWithHistory([v('1', 'create users', 11)], [applied(V1)]), [
    "V1__create_users.sql: description changed after it was applied (was 'create auth')",
  ]);
});

test('applied migration missing locally', () => {
  assert.deepEqual(compareWithHistory([V2], [applied(V1), applied(V2)]), [
    'V1__create_auth.sql: applied to the database but not found locally',
  ]);
});

test('future migration (applied by a newer release) is ignored', () => {
  assert.deepEqual(compareWithHistory([V1], [applied(V1), applied(V2)]), []);
});

test('failed migration', () => {
  const problems = compareWithHistory([V1, V2], [applied(V1), applied(V2, { success: false })]);
  assert.ok(problems.includes('V2__create_projects.sql: failed migration (fix it, then run the migrate step again)'));
});

test('two scripts with the same version', () => {
  const problems = compareWithHistory([V1, v('1.0', 'other', 5)], [applied(V1)]);
  assert.match(problems[0]!, /V1_0__other\.sql: more than one migration with version 1\.0/);
});

test('versions match numerically (1.0 is 1)', () => {
  assert.deepEqual(compareWithHistory([v('1.0', 'create auth', 11)], [applied(V1)]), []);
});

test('pending repeatable script', () => {
  assert.deepEqual(compareWithHistory([V1, HELLO], [applied(V1)]), ['R__hello.sql: pending (not applied yet)']);
});

test('changed repeatable script (for example an edited function)', () => {
  assert.deepEqual(compareWithHistory([r('hello', 44)], [applied(HELLO)]), ['R__hello.sql: changed since it was applied']);
});

test('the last run of a repeatable script counts', () => {
  const edited = r('hello', 44);
  assert.deepEqual(compareWithHistory([edited], [applied(HELLO), applied(edited)]), []);
});

test('repeatable script deleted locally: not a problem (Flyway ignores it too, repeatable:missing)', () => {
  assert.deepEqual(compareWithHistory([], [applied(HELLO)]), []);
});

test('baseline marks versions as applied', () => {
  const baseline = applied(v('1', '<< Flyway Baseline >>', 0), { type: 'BASELINE', checksum: null });
  assert.deepEqual(compareWithHistory([V1, V2], [baseline, applied(V2)]), []);
});

test("the functions a SQL file creates: schema.name, unqualified ones in protected (Flyway's default schema)", () => {
  const sql = [
    "CREATE OR REPLACE FUNCTION public.hello(name text DEFAULT 'world')",
    'create function Protected.Helper() returns int',
    'CREATE OR REPLACE PROCEDURE public."Mixed_Case"(a int)',
    'CREATE FUNCTION job_count_users (payload jsonb)',
    '-- CREATE FUNCTION public.in_a_comment() (still counted: a name, not a check of the SQL)',
    'DROP FUNCTION IF EXISTS public.dropped(text);',
    "COMMENT ON FUNCTION public.hello(text) IS 'Says hello.';",
    'CREATE TRIGGER t AFTER INSERT ON protected.x FOR EACH ROW EXECUTE FUNCTION protected.trigger_fn();',
  ].join('\n');
  assert.deepEqual(createdFunctions(sql).sort(), [
    'protected.helper',
    'protected.job_count_users',
    'public.Mixed_Case',
    'public.hello',
    'public.in_a_comment',
  ]);
});
