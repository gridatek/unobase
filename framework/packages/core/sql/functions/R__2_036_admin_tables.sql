-- The project's tables, for the admin's pages (docs/features/admin.md, "The tables"). The backend checks who asks: an admin
-- with the read_tables role.

-- Those that the migrations made, but the framework's and Flyway's own. A partition's rows are in its table's.
CREATE OR REPLACE FUNCTION ub.project_tables()
RETURNS TABLE (name text, estimated_rows bigint, row_level_security boolean, id oid)
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
    -- Never analyzed, a table has no estimate yet (-1).
    SELECT format('%I.%I', n.nspname, c.relname), CASE WHEN c.reltuples >= 0 THEN c.reltuples::bigint END, c.relrowsecurity, c.oid
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition AND c.relname <> 'flyway_schema_history'
      AND n.nspname <> 'ub' AND n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg\_%'
      AND c.relowner = (SELECT u.nspowner FROM pg_namespace u WHERE u.nspname = 'ub')
    ORDER BY format('%I.%I', n.nspname, c.relname) COLLATE "C"
$$;

-- The rows of a table, the last of its primary key first, with the rights of whoever runs it: for a request, those that the
-- policies show, and the columns it may read. table_name as ub.project_tables() writes it; after: the key of the last row
-- already read. Each value is its text, cut when it is long. {columns: [{name, type, key}], rows: [[key, values], …]}
CREATE OR REPLACE FUNCTION ub.read_table(table_name text, after text[], max_rows int)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog
AS $$
DECLARE
    wanted oid := (SELECT t.id FROM ub.project_tables() t WHERE t.name = table_name);
    columns jsonb;
    cells text;
    keys int;
    key_columns text;
    key_texts text;
    key_after text;
    key_order text;
    key_schemas text;
    found jsonb;
BEGIN
    IF wanted IS NULL THEN
        RAISE EXCEPTION 'No table %', table_name USING ERRCODE = 'P0002';
    END IF;

    WITH readable AS (
        SELECT a.attnum, a.attname, format_type(a.atttypid, a.atttypmod) AS type, a.atttypid = 'bytea'::regtype AS is_bytes,
               array_position((i.indkey::int2[])[0:i.indnkeyatts - 1], a.attnum) AS place, i.indnkeyatts AS places, s.nspname AS schema
        FROM pg_class c
        JOIN pg_attribute a ON a.attrelid = c.oid
        JOIN pg_type t ON t.oid = a.atttypid
        JOIN pg_namespace s ON s.oid = t.typnamespace
        LEFT JOIN pg_index i ON i.indrelid = c.oid AND i.indisprimary
        WHERE c.oid = wanted AND a.attnum > 0 AND NOT a.attisdropped
          AND has_schema_privilege(c.relnamespace, 'USAGE') AND has_column_privilege(c.oid, a.attnum, 'SELECT')
    )
    SELECT jsonb_agg(jsonb_build_object('name', attname, 'type', type, 'key', place IS NOT NULL) ORDER BY attnum),
           string_agg(CASE WHEN is_bytes THEN format('octet_length(t.%I) || '' bytes''', attname)
                           ELSE format('CASE WHEN length(t.%1$I::text) > 1000 THEN left(t.%1$I::text, 1000) || ''…'' ELSE t.%1$I::text END', attname)
                      END, ', ' ORDER BY attnum),
           -- A part of the key is hidden: no order, so no next rows.
           CASE WHEN count(place) = max(places) THEN count(place) ELSE 0 END,
           string_agg(format('t.%I', attname), ', ' ORDER BY place) FILTER (WHERE place IS NOT NULL),
           string_agg(format('t.%I::text', attname), ', ' ORDER BY place) FILTER (WHERE place IS NOT NULL),
           string_agg(format('($1)[%s]::%s', place, type), ', ' ORDER BY place) FILTER (WHERE place IS NOT NULL),
           string_agg(format('t.%I DESC', attname), ', ' ORDER BY place) FILTER (WHERE place IS NOT NULL),
           string_agg(DISTINCT format('%I', schema), ', ') FILTER (WHERE place IS NOT NULL AND schema <> 'pg_catalog')
    INTO columns, cells, keys, key_columns, key_texts, key_after, key_order, key_schemas
    FROM readable;

    IF columns IS NULL THEN
        RETURN '{"columns": [], "rows": []}';
    END IF;
    IF after IS NOT NULL AND cardinality(after) <> keys THEN
        RAISE EXCEPTION 'Not a key of %', table_name USING ERRCODE = '22023';
    END IF;
    -- The key's own order: that of citext, say, is in its schema. Until this function ends.
    IF key_schemas IS NOT NULL THEN
        PERFORM set_config('search_path', 'pg_catalog, ' || key_schemas, true);
    END IF;

    EXECUTE format(
        'SELECT jsonb_agg(jsonb_build_array(r.key, r.cells)) FROM (SELECT %s AS key, ARRAY[%s]::text[] AS cells FROM %s t %s %s LIMIT $2) r',
        CASE WHEN keys > 0 THEN format('ARRAY[%s]::text[]', key_texts) ELSE 'NULL::text[]' END,
        cells,
        table_name,
        CASE WHEN after IS NOT NULL THEN format('WHERE (%s) < (%s)', key_columns, key_after) END,
        CASE WHEN keys > 0 THEN 'ORDER BY ' || key_order END
    ) INTO found USING after, max_rows;
    RETURN jsonb_build_object('columns', columns, 'rows', coalesce(found, '[]'));
END;
$$;

-- The same, everyone's rows: as the tables' owner, whom policies don't hold, or an error (row_security) where they do. For
-- the backend itself only (afterMigrate.sql gives it the right), never for a request.
CREATE OR REPLACE FUNCTION ub.read_table_past_policies(table_name text, after text[], max_rows int)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
SET row_security = off
AS $$
    SELECT ub.read_table(table_name, after, max_rows)
$$;

REVOKE ALL ON FUNCTION ub.read_table_past_policies(text, text[], int) FROM PUBLIC;
