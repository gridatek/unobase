-- Flyway callback: runs before every migrate, with the owner account. See docs/database/migrations.md.
-- Creates the roles requests run as, and the application's login role.
-- ${app_user} and ${app_password} are Flyway placeholders (from db.app-user / db.app-password);
-- they are used only in callbacks, never in project SQL files.
DO $$
BEGIN
    -- No ub.users: Unobase was never installed here, so this history isn't the project's. Its run would take it for its own.
    IF to_regclass('ub.users') IS NULL AND to_regclass('public.flyway_schema_history') IS NOT NULL THEN
        RAISE EXCEPTION 'This database can''t be used as it is: another app''s Flyway history is in public (public.flyway_schema_history), where the project''s goes. Give Unobase its own database, or move that history to another schema';
    END IF;

    IF '${app_user}' = current_user THEN
        RAISE EXCEPTION 'The application account (%) must differ from the migration (owner) account: table owners bypass row-level security', '${app_user}';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon NOLOGIN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated NOLOGIN;
    END IF;

    -- The application's login: used by the connection pool, can only switch to anon / authenticated.
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${app_user}') THEN
        EXECUTE format('CREATE ROLE %I LOGIN PASSWORD %L', '${app_user}', '${app_password}');
    ELSE
        EXECUTE format('ALTER ROLE %I LOGIN PASSWORD %L', '${app_user}', '${app_password}');
    END IF;
    EXECUTE format('GRANT anon, authenticated TO %I', '${app_user}');
END
$$;
