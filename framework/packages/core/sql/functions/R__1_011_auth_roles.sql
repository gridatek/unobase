-- App roles in SQL (docs/auth/authentication.md, "Roles"): check them in functions and policies, give them from SQL.
-- In external mode (docs/auth/external-auth.md), the roles come from the request's access token instead: the backend sets
-- app.roles (a JSON array) for the transaction, and ub_auth.user_roles is not used.
-- On a login server (docs/auth/login-server.md), a role can be given in one of its apps (app: its client id): carried by
-- that app's tokens only. Roles without an app are this app's own, and never leave it.

-- True when the logged-in user has this role; false otherwise (or not logged in). For RLS policies and functions:
--   IF NOT ub_auth.has_role('admin') THEN RAISE EXCEPTION 'Admins only' USING ERRCODE = '42501'; END IF;
-- SECURITY DEFINER: request roles can't read ub_auth.user_roles.
CREATE OR REPLACE FUNCTION ub_auth.has_role(role_name text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
    SELECT CASE
        WHEN coalesce(current_setting('app.roles', true), '') <> ''
            THEN current_setting('app.roles')::jsonb ? role_name
        ELSE EXISTS (SELECT 1 FROM ub_auth.user_roles r
                     WHERE r.user_id = ub_auth.user_id() AND r.role = role_name AND r.app IS NULL)
    END
$$;

-- The logged-in user's roles, sorted (empty when not logged in).
CREATE OR REPLACE FUNCTION ub_auth.roles()
RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
    SELECT CASE
        WHEN coalesce(current_setting('app.roles', true), '') <> ''
            THEN ARRAY(SELECT jsonb_array_elements_text(current_setting('app.roles')::jsonb) ORDER BY 1)
        ELSE (SELECT coalesce(array_agg(r.role ORDER BY r.role), '{}')
              FROM ub_auth.user_roles r WHERE r.user_id = ub_auth.user_id() AND r.app IS NULL)
    END
$$;

-- Raises for a user of external mode (docs/auth/external-auth.md): a copy of a login server's account, whose roles come
-- from its tokens. Used by grant_role and revoke_role.
CREATE OR REPLACE FUNCTION ub_auth.assert_local_roles(user_id uuid)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM ub_auth.accounts a
               WHERE a.user_id = assert_local_roles.user_id AND a.provider_id = 'external') THEN
        RAISE EXCEPTION 'This user''s roles come from the login server (docs/auth/external-auth.md): change them there'
            USING ERRCODE = '22023';
    END IF;
END;
$$;

-- Raises when app (a client id of ub_auth.register_client) isn't one of this login server's apps.
CREATE OR REPLACE FUNCTION ub_auth.assert_app(app text)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    IF app IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ub_auth.oauth_clients c WHERE c.client_id = assert_app.app) THEN
        RAISE EXCEPTION 'No app % (register it with ub_auth.register_client, docs/auth/login-server.md)', app
            USING ERRCODE = 'P0002';
    END IF;
END;
$$;

-- The versions without an app, replaced by the ones below (edited in place before 1.0, docs/database/migrations.md).
DROP FUNCTION IF EXISTS ub_auth.grant_role(uuid, text);
DROP FUNCTION IF EXISTS ub_auth.revoke_role(uuid, text);

-- Gives a role to a user (nothing if they have it). From SQL only: a seed, a migration, psql, or a SECURITY DEFINER
-- function of the project that checks who may call it. Request roles can't run it: they can't write
-- ub_auth.user_roles (and /rpc exposes only the public schema).
--   SELECT ub_auth.grant_role(id, 'admin') FROM ub_auth.users WHERE email = 'me@example.com';
-- On a login server, app gives the role in one of its apps only (docs/auth/login-server.md):
--   SELECT ub_auth.grant_role(id, 'admin', 'shop') FROM ub_auth.users WHERE email = 'me@example.com';
-- Not for the users of external mode: their roles come from the login server.
CREATE OR REPLACE FUNCTION ub_auth.grant_role(user_id uuid, role_name text, app text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM ub_auth.assert_local_roles(grant_role.user_id);
    PERFORM ub_auth.assert_app(grant_role.app);
    INSERT INTO ub_auth.user_roles (user_id, role, app) VALUES (grant_role.user_id, role_name, grant_role.app)
    ON CONFLICT DO NOTHING;
END;
$$;

-- Takes a role away from a user (nothing if they don't have it): in this app, or in one app of a login server. Like
-- ub_auth.grant_role, from SQL only.
CREATE OR REPLACE FUNCTION ub_auth.revoke_role(user_id uuid, role_name text, app text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM ub_auth.assert_local_roles(revoke_role.user_id);
    PERFORM ub_auth.assert_app(revoke_role.app);
    DELETE FROM ub_auth.user_roles r
    WHERE r.user_id = revoke_role.user_id AND r.role = role_name AND r.app IS NOT DISTINCT FROM revoke_role.app;
END;
$$;
