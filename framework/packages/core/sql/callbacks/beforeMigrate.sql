-- Flyway callback: runs before every migrate, with the owner account. See docs/database/migrations.md.
-- Creates ub_caller, the role of whoever makes a request, ub_reader, what an AI assistant may read, and the application's
-- login role.
-- Flyway fills in ${ub:app_user} and ${ub:app_password} (db.app-user, db.app-password), in the callbacks only:
-- in the project's SQL, any other ${…} is text (FLYWAY_PLACEHOLDER_PREFIX).
DO $$
BEGIN
    -- No ub.users: Unobase was never installed here, so this history isn't the project's. Its run would take it for its own.
    IF to_regclass('ub.users') IS NULL AND to_regclass('public.flyway_schema_history') IS NOT NULL THEN
        RAISE EXCEPTION 'This database can''t be used as it is: another app''s Flyway history is in public (public.flyway_schema_history), where the project''s goes. Give Unobase its own database, or move that history to another schema';
    END IF;

    IF '${ub:app_user}' = current_user THEN
        RAISE EXCEPTION 'The application account (%) must differ from the migration (owner) account: table owners bypass row-level security', '${ub:app_user}';
    END IF;

    -- With or without a login: ub.user_id() says who is asking.
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ub_caller') THEN
        CREATE ROLE ub_caller NOLOGIN;
    END IF;

    -- What unobase mcp reads as, by a login that it makes on the developer's machine; nobody has this role elsewhere.
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ub_reader') THEN
        CREATE ROLE ub_reader NOLOGIN;
    END IF;

    -- The application's login: used by the connection pool, can only switch to ub_caller.
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ub:app_user}') THEN
        EXECUTE format('CREATE ROLE %I LOGIN PASSWORD %L', '${ub:app_user}', '${ub:app_password}');
    ELSE
        EXECUTE format('ALTER ROLE %I LOGIN PASSWORD %L', '${ub:app_user}', '${ub:app_password}');
    END IF;
    EXECUTE format('GRANT ub_caller TO %I', '${ub:app_user}');
END
$$;
