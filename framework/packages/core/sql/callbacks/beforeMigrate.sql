-- Flyway callback: runs before every migrate, with the owner account. See docs/database/migrations.md.
-- Creates the roles requests run as, and the application's login role.
-- ${app_user} and ${app_password} are Flyway placeholders (from UB_DB_APP_USER / UB_DB_APP_PASSWORD);
-- they are used only in callbacks, never in project SQL files.
DO $$
BEGIN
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
