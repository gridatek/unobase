-- Flyway callback: runs before every migrate, with the owner account. See docs/database/migrations.md.
-- Creates the roles requests run as, and the application's login role.
-- ${app_user} and ${app_password} are Flyway placeholders (from db.app-user / db.app-password);
-- they are used only in callbacks, never in project SQL files.
DO $$
BEGIN
    -- Before 0.13 the framework's tables were in ub_auth, ub_jobs, ...: new, empty ones would be created beside them.
    IF to_regnamespace('ub_flyway') IS NOT NULL THEN
        RAISE EXCEPTION 'This database was made with Unobase 0.12 or before, and can''t be upgraded: its tables have moved to other schemas. Create a new one (locally: unobase db-reset, which deletes its data). See CHANGELOG.md, 0.13.0';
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
