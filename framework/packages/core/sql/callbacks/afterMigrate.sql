-- Flyway callback: runs after every migrate (even when nothing was pending), with the owner account.
-- See docs/database/migrations.md.
--   1. Grants rights on the schemas and tables this account owns (the tables' policies, if any, still filter rows).
--      Another app's, in a database it shares with the project, are not ours to open.
--   2. History tables (the framework's and the project's): read-only for the application (startup check), nothing for
--      requests (ub_caller).
--   3. The audit log (docs/database/audit-log.md): the application reads it and deletes old entries, its trigger alone writes.
--      The trigger is ours to put on a table: on one of their own, anybody could write what they want.
--      Reading a table past its policies (docs/features/admin.md, "The tables"): the application itself, never requests.
--   4. ub_reader (unobase mcp, docs/get-started/cli.md): reads the project's tables, and the framework's without its secrets.
--   5. Fails if a table exists in fn: fn holds only the API's functions.
DO $$
DECLARE
    me oid := (SELECT oid FROM pg_roles WHERE rolname = current_user);
    schema_name text;
    relation record;
    fn_tables text;
    history text;
BEGIN
    -- public belongs to the database's owner; a project's table can be in a schema someone else made.
    FOR schema_name IN
        SELECT n.nspname FROM pg_namespace n
        WHERE n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema'
          AND (n.nspowner = me OR n.nspname = 'public'
               OR EXISTS (SELECT 1 FROM pg_class c WHERE c.relnamespace = n.oid AND c.relowner = me))
        ORDER BY n.nspname
    LOOP
        EXECUTE format('GRANT USAGE ON SCHEMA %I TO ub_caller, ub_reader, %I', schema_name, '${ub:app_user}');
    END LOOP;

    -- Tables, views and sequences. The framework's (ub): the application itself only, never requests (realtime and
    -- jobs: through their SECURITY DEFINER functions, docs/features/realtime.md, docs/features/jobs.md), whatever
    -- the database's default privileges gave them. No Flyway history, in any schema.
    FOR relation IN
        SELECT format('%s %I.%I', CASE c.relkind WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END, n.nspname, c.relname) AS name,
               CASE c.relkind WHEN 'S' THEN 'USAGE, SELECT' ELSE 'SELECT, INSERT, UPDATE, DELETE' END AS rights,
               n.nspname = 'ub' AS framework
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relowner = me AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND c.relname <> 'flyway_schema_history'
          AND n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema'
        ORDER BY 1
    LOOP
        EXECUTE format('GRANT %s ON %s TO %I', relation.rights, relation.name, '${ub:app_user}');
        IF relation.framework THEN
            EXECUTE format('REVOKE ALL ON %s FROM PUBLIC, ub_caller, ub_reader', relation.name);
        ELSE
            EXECUTE format('GRANT %s ON %s TO ub_caller', relation.rights, relation.name);
            EXECUTE format('GRANT SELECT ON %s TO ub_reader', relation.name);
        END IF;
    END LOOP;

    -- The two history tables, the framework's and the project's (docs/database/migrations.md): read-only for the app
    -- (its startup check), nothing for requests, whatever the database's default privileges gave them. The project's
    -- isn't there yet after the framework's first run.
    FOREACH history IN ARRAY ARRAY['ub.flyway_schema_history', 'public.flyway_schema_history'] LOOP
        IF to_regclass(history) IS NOT NULL THEN
            EXECUTE format('REVOKE ALL ON %s FROM PUBLIC, ub_caller, %I', history, '${ub:app_user}');
            EXECUTE format('GRANT SELECT ON %s TO %I', history, '${ub:app_user}');
        END IF;
    END LOOP;

    EXECUTE format('REVOKE ALL ON ub.audit_log FROM %I', '${ub:app_user}');
    EXECUTE format('GRANT SELECT, DELETE ON ub.audit_log TO %I', '${ub:app_user}');
    EXECUTE format('REVOKE ALL ON FUNCTION ub.audit_change() FROM PUBLIC, ub_caller, %I', '${ub:app_user}');
    REVOKE ALL ON FUNCTION ub.read_table_past_policies(text, text[], int) FROM PUBLIC, ub_caller, ub_reader;
    EXECUTE format('GRANT EXECUTE ON FUNCTION ub.read_table_past_policies(text, text[], int) TO %I', '${ub:app_user}');

    -- No password, token or key. Of the jobs, not what they were given: an email's has its link or its code.
    GRANT SELECT ON ub.users, ub.files, ub.events, ub.presence, ub.schedules, ub.audit_log TO ub_reader;
    GRANT SELECT (id, kind, run_as, user_id, status, attempts, max_attempts, run_at, urgent, last_error, created_at, finished_at)
        ON ub.jobs TO ub_reader;

    SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO fn_tables
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'fn' AND c.relkind IN ('r', 'p');
    IF fn_tables IS NOT NULL THEN
        RAISE EXCEPTION 'Tables are not allowed in the fn schema (only the API''s functions go there). Move these tables to public or another schema: %', fn_tables;
    END IF;
END
$$;
