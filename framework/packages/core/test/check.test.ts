import assert from 'node:assert/strict';
import { test } from 'node:test';

import { compareWithHistory, createdFunctions, publicFunctions } from '../../core/src/migrations/check.ts';

// The comparison with Flyway's history is tested on real ones (migrations.it.ts), but for a failed row: Flyway 13 keeps
// none on PostgreSQL, where a failed migration stays pending.
test('a failed row in the history', () => {
  const row = { installed_rank: 1, version: '1', description: 'x', type: 'SQL', script: 'V1__x.sql', checksum: 1, success: false };
  assert.deepEqual(compareWithHistory([], [row]), ['V1__x.sql: failed migration (fix it, then run the migrate step again)']);
});

test("the functions a SQL file creates: schema.name, unqualified ones in public (Flyway's default schema)", () => {
  const sql = [
    "CREATE OR REPLACE FUNCTION fn.hello(name text DEFAULT 'world')",
    'create function Public.Helper() returns int',
    'CREATE OR REPLACE PROCEDURE public."Mixed_Case"(a int)',
    'CREATE FUNCTION job_count_users (payload jsonb)',
    '-- CREATE FUNCTION fn.in_a_comment() (still counted: a name, not a check of the SQL)',
    'DROP FUNCTION IF EXISTS fn.dropped(text);',
    "COMMENT ON FUNCTION fn.hello(text) IS 'Says hello.';",
    'CREATE TRIGGER t AFTER INSERT ON public.x FOR EACH ROW EXECUTE FUNCTION public.trigger_fn();',
  ].join('\n');
  assert.deepEqual(createdFunctions(sql).sort(), [
    'fn.hello',
    'fn.in_a_comment',
    'public.Mixed_Case',
    'public.helper',
    'public.job_count_users',
  ]);
});

test('the functions whose comment in a SQL file says @public, however the string is written; a commented-out one is not said', () => {
  const sql = [
    '-- fn.none is not callable without a login (@public).',
    "COMMENT ON FUNCTION fn.none(text) IS 'For users.';",
    "COMMENT ON FUNCTION fn.escaped(text) IS E'It\\'s for visitors; too.\\n@public';",
    "comment on function FN.Several_Lines() is 'The products; on sale.\n@public\n';",
    "COMMENT ON FUNCTION fn.joined(numeric(10,2)) IS E'The products.\\n'\n  '@public';",
    'COMMENT ON FUNCTION fn."Dollars"() IS $c$The shop\'s products.\n@public$c$;',
    "COMMENT ON FUNCTION unqualified() IS E'In public.\\n@public';",
    'COMMENT ON FUNCTION fn.closed() IS NULL; -- was @public',
    "-- COMMENT ON FUNCTION fn.commented_out() IS E'The products.\\n@public';",
    "-- The shop's products, closed for now:",
    'SELECT name AS "the shop\'s" FROM public.shops;',
    "/*\nCOMMENT ON FUNCTION fn.in_a_block() IS E'The products on sale.\\n@public';\n*/",
    "/* It's closed. /* For visitors: */ COMMENT ON FUNCTION fn.in_a_nested_block() IS '@public'; */",
    "DO $$ BEGIN /* COMMENT ON FUNCTION fn.in_a_body() IS '@public'; */ END $$;",
    "COMMENT ON TABLE fn.a_table IS '@public';",
  ].join('\n');
  assert.deepEqual(publicFunctions(sql).sort(), ['fn.Dollars', 'fn.escaped', 'fn.joined', 'fn.several_lines', 'public.unqualified']);
});

test("the functions whose comment says @public: in a string ('image/*', a cron schedule), a comment mark comments nothing out", () => {
  const sql = [
    "INSERT INTO public.accepted_types (type) VALUES ('image/*');",
    "COMMENT ON FUNCTION fn.search() IS E'The shop\\'s -- by name.'; COMMENT ON FUNCTION fn.list_products() IS '@public';",
    "SELECT ub.schedule_job('report', '*/15 * * * *', 'rebuild_report');",
  ].join('\n');
  assert.deepEqual(publicFunctions(sql), ['fn.list_products']);
});
