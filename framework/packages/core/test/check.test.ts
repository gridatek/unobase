import assert from 'node:assert/strict';
import { test } from 'node:test';

import { compareWithHistory, createdFunctions } from '../../core/src/migrations/check.ts';

// The comparison with Flyway's history is tested on real ones (migrations.it.ts), but for a failed row: Flyway 13 keeps
// none on PostgreSQL, where a failed migration stays pending.
test('a failed row in the history', () => {
  const row = { installed_rank: 1, version: '1', description: 'x', type: 'SQL', script: 'V1__x.sql', checksum: 1, success: false };
  assert.deepEqual(compareWithHistory([], [row]), ['V1__x.sql: failed migration (fix it, then run the migrate step again)']);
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
