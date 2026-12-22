-- Flyway callback: runs after every migrate (even when nothing was pending), with the owner account.
-- See docs/database/migrations.md.
--   1. Grants rights on schemas and tables (the tables' policies, if any, still filter rows).
--   2. History tables (the framework's and the project's): read-only for the application (startup check), nothing for
--      request roles.
--   3. Fails if a table exists in fn: fn holds only the API's functions.
DO $$
DECLARE
    schema_name text;
    fn_tables text;
    history text;
BEGIN
    FOR schema_name IN
        SELECT nspname FROM pg_namespace
        WHERE nspname NOT LIKE 'pg\_%' AND nspname <> 'information_schema'
        ORDER BY nspname
    LOOP
        EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated, %I', schema_name, '${app_user}');
        IF schema_name = 'ub' THEN
            -- The framework's tables: reserved to the application itself, never to request roles (realtime and jobs: through their SECURITY DEFINER functions only,
            -- docs/features/realtime.md, docs/features/jobs.md).
            EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %I TO %I',
                           schema_name, '${app_user}');
            EXECUTE format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA %I TO %I', schema_name, '${app_user}');
        ELSE
            EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %I TO anon, authenticated, %I',
                           schema_name, '${app_user}');
            EXECUTE format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA %I TO anon, authenticated, %I',
                           schema_name, '${app_user}');
        END IF;
    END LOOP;

    -- The two history tables, the framework's and the project's (docs/database/migrations.md): read-only for the app (its
    -- startup check), nothing for request roles. Both every time: this callback runs after each of the two runs.
    FOREACH history IN ARRAY ARRAY['ub.flyway_schema_history', 'public.flyway_schema_history'] LOOP
        IF to_regclass(history) IS NOT NULL THEN
            EXECUTE format('REVOKE ALL ON %s FROM anon, authenticated, %I', history, '${app_user}');
            EXECUTE format('GRANT SELECT ON %s TO %I', history, '${app_user}');
        END IF;
    END LOOP;

    -- Another app's own Flyway history, in a database it shares with the project, in any other schema: nobody
    -- here needs it.
    FOR schema_name IN
        SELECT schemaname FROM pg_tables WHERE tablename = 'flyway_schema_history' AND schemaname NOT IN ('ub', 'public')
    LOOP
        EXECUTE format('REVOKE ALL ON %I.flyway_schema_history FROM anon, authenticated, %I', schema_name, '${app_user}');
    END LOOP;

    SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO fn_tables
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'fn' AND c.relkind IN ('r', 'p');
    IF fn_tables IS NOT NULL THEN
        RAISE EXCEPTION 'Tables are not allowed in the fn schema (only the API''s functions go there). Move these tables to public or another schema: %', fn_tables;
    END IF;
END
$$;
