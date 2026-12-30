-- The audit log (docs/database/audit-log.md): who changed which row, when and how. In a migration or a function's file, one line
-- for each table to follow:
--   SELECT ub.audit_changes('public.orders', ignored_columns => ARRAY['updated_at']);
-- And to read it, in a function that checks who may:
--   SELECT * FROM ub.row_history('public.orders', jsonb_build_object('id', order_id));

-- The trigger of ub.audit_changes: the table, its primary key, the columns left out. SECURITY DEFINER: nobody else can
-- write in the log.
CREATE OR REPLACE FUNCTION ub.audit_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
    key_columns text[] := TG_ARGV[1];
    ignored text[] := TG_ARGV[2];
    was jsonb := to_jsonb(OLD);
    is_now jsonb := to_jsonb(NEW);
    row_key jsonb;
    gone text;
BEGIN
    -- A renamed column would no longer be left out, a secret one among them.
    SELECT name INTO gone FROM unnest(key_columns || ignored) AS name WHERE NOT coalesce(was, is_now) ? name LIMIT 1;
    IF FOUND THEN
        RAISE EXCEPTION '% has no column "%" anymore: call ub.audit_changes again with its columns now', TG_ARGV[0], gone
            USING ERRCODE = '42703';
    END IF;
    SELECT jsonb_object_agg(name, coalesce(was, is_now) -> name) INTO row_key FROM unnest(key_columns) AS name;
    was := was - ignored;
    is_now := is_now - ignored;
    IF TG_OP = 'UPDATE' THEN
        IF was = is_now THEN
            RETURN NULL;
        END IF;
        SELECT jsonb_object_agg(part.key, part.value), jsonb_object_agg(part.key, is_now -> part.key) INTO was, is_now
        FROM jsonb_each(was) AS part WHERE part.value <> is_now -> part.key;
    END IF;
    INSERT INTO ub.audit_log (table_name, row_key, change, old_values, new_values, user_id, impersonated_by)
    VALUES (TG_ARGV[0], row_key, lower(TG_OP), was, is_now, ub.user_id(), ub.impersonated_by());
    RETURN NULL;
END
$$;

-- Again for the same table: its columns are replaced. Not anymore: DROP TRIGGER audit_changes ON public.orders.
CREATE OR REPLACE FUNCTION ub.audit_changes(table_name regclass, ignored_columns text[] DEFAULT '{}')
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
    key_columns text[] := ARRAY(
        SELECT CAST(a.attname AS text) FROM pg_index i
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
        WHERE i.indrelid = table_name AND i.indisprimary ORDER BY a.attnum);
    ignored text[] := coalesce(ignored_columns, '{}');
    wrong text;
BEGIN
    IF table_name = CAST('ub.audit_log' AS regclass) THEN
        RAISE EXCEPTION 'The audit log can''t follow itself' USING ERRCODE = '22023';
    END IF;
    IF key_columns = '{}' THEN
        RAISE EXCEPTION '% has no primary key: nothing would say which row changed', table_name USING ERRCODE = '22023';
    END IF;
    SELECT name INTO wrong FROM unnest(ignored) AS name
    WHERE NOT EXISTS (
        SELECT 1 FROM pg_attribute a WHERE a.attrelid = table_name AND a.attname = name AND a.attnum > 0 AND NOT a.attisdropped)
    LIMIT 1;
    IF FOUND THEN
        RAISE EXCEPTION '% has no column "%"', table_name, wrong USING ERRCODE = '42703';
    END IF;
    SELECT name INTO wrong FROM unnest(ignored) AS name WHERE name = ANY (key_columns) LIMIT 1;
    IF FOUND THEN
        RAISE EXCEPTION '"%" is in the primary key of %: it can''t be ignored', wrong, table_name USING ERRCODE = '22023';
    END IF;
    EXECUTE format(
        'CREATE OR REPLACE TRIGGER audit_changes AFTER INSERT OR UPDATE OR DELETE ON %s FOR EACH ROW EXECUTE FUNCTION ub.audit_change(%L, %L, %L)',
        table_name, table_name, key_columns, ignored);
END
$$;

-- The changes of a row, the newest first: its primary key by name, {"id": 42}. With some of its columns, every row that has
-- them; '{}', the whole table. For anyone who calls it: check who may read it first.
CREATE OR REPLACE FUNCTION ub.row_history(table_name regclass, row_key jsonb)
RETURNS SETOF ub.audit_log
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
    SELECT l.* FROM ub.audit_log l
    WHERE l.table_name = CAST(row_history.table_name AS text) AND l.row_key @> row_history.row_key
    ORDER BY l.id DESC
$$;

COMMENT ON FUNCTION ub.row_history(regclass, jsonb) IS
    'The changes of a row in the audit log, the newest first, for any caller. See docs/database/audit-log.md.';
COMMENT ON TABLE ub.audit_log
    IS 'Who changed which row, when and how, in the tables that ub.audit_changes() follows. See docs/database/audit-log.md.';
COMMENT ON COLUMN ub.audit_log.user_id IS 'Null: the application (a job, a migration, asSystem), or a visitor.';
COMMENT ON COLUMN ub.audit_log.impersonated_by IS 'The admin who was acting as this user.';
