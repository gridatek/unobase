-- App roles in SQL (docs/auth/authentication.md, "Roles"): check them in functions and policies, give them from SQL.
-- In external mode (docs/auth/external-auth.md), the roles come from the request's access token instead: the backend sets
-- app.roles (a JSON array) for the transaction, and ub.user_roles is not used.
-- On a login server (docs/auth/login-server.md), a role can be given in one of its apps (app: its client id): carried by
-- that app's tokens only. Roles without an app are this app's own, and never leave it.

-- True when the logged-in user has this role; false otherwise (or not logged in). For RLS policies and conditions; to
-- refuse everyone else, ub.require_role.
-- SECURITY DEFINER: requests can't read ub.user_roles.
CREATE OR REPLACE FUNCTION ub.has_role(role_name text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
    SELECT CASE
        WHEN coalesce(current_setting('app.roles', true), '') <> ''
            THEN current_setting('app.roles')::jsonb ? role_name
        ELSE EXISTS (SELECT 1 FROM ub.user_roles r
                     WHERE r.user_id = ub.user_id() AND r.role = role_name AND r.app IS NULL)
    END
$$;

-- Refuses a caller without this role: the error of requireRole in the backend's code, 403 forbidden. Outside a request
-- too: the backend's own account has no roles. First in a function, whoever calls it:
--   PERFORM ub.require_role('admin');  (LANGUAGE sql: SELECT)
-- A statement of its own, never in a WITH: PostgreSQL doesn't run one that nothing reads.
CREATE OR REPLACE FUNCTION ub.require_role(role_name text)
RETURNS void
LANGUAGE plpgsql
STABLE
AS $$
BEGIN
    -- IS NOT TRUE: a null role_name is refused too.
    IF ub.has_role(role_name) IS NOT TRUE THEN
        RAISE EXCEPTION 'This needs the % role', role_name USING ERRCODE = '42501';
    END IF;
END;
$$;

-- The logged-in user's roles, sorted (empty when not logged in).
CREATE OR REPLACE FUNCTION ub.roles()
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
              FROM ub.user_roles r WHERE r.user_id = ub.user_id() AND r.app IS NULL)
    END
$$;

-- Raises for a user of external mode (docs/auth/external-auth.md): a copy of a login server's account, whose roles come
-- from its tokens. Used by grant_role and revoke_role.
CREATE OR REPLACE FUNCTION ub.assert_local_roles(user_id uuid)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM ub.accounts a
               WHERE a.user_id = assert_local_roles.user_id AND a.provider_id = 'external') THEN
        RAISE EXCEPTION 'This user''s roles come from the login server (docs/auth/external-auth.md): change them there'
            USING ERRCODE = '22023';
    END IF;
END;
$$;

-- Raises when app (a client id of ub.register_client) isn't one of this login server's apps.
CREATE OR REPLACE FUNCTION ub.assert_app(app text)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    IF app IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ub.oauth_clients c WHERE c.client_id = assert_app.app) THEN
        RAISE EXCEPTION 'No app % (register it with ub.register_client, docs/auth/login-server.md)', app
            USING ERRCODE = 'P0002';
    END IF;
END;
$$;

-- Gives a role to a user (nothing if they have it). From SQL only: a seed, a migration, psql, or a SECURITY DEFINER
-- function of the project that checks who may call it. Requests can't run it: they can't write
-- ub.user_roles (and /rpc exposes only the fn schema).
--   SELECT ub.grant_role(id, 'admin') FROM ub.users WHERE email = 'me@example.com';
-- On a login server, app gives the role in one of its apps only (docs/auth/login-server.md):
--   SELECT ub.grant_role(id, 'admin', 'shop') FROM ub.users WHERE email = 'me@example.com';
-- Not for the users of external mode: their roles come from the login server.
CREATE OR REPLACE FUNCTION ub.grant_role(user_id uuid, role_name text, app text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM ub.assert_local_roles(grant_role.user_id);
    PERFORM ub.assert_app(grant_role.app);
    INSERT INTO ub.user_roles (user_id, role, app) VALUES (grant_role.user_id, role_name, grant_role.app)
    ON CONFLICT DO NOTHING;
END;
$$;

-- Takes a role away from a user (nothing if they don't have it): in this app, or in one app of a login server. Like
-- ub.grant_role, from SQL only.
CREATE OR REPLACE FUNCTION ub.revoke_role(user_id uuid, role_name text, app text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM ub.assert_local_roles(revoke_role.user_id);
    PERFORM ub.assert_app(revoke_role.app);
    DELETE FROM ub.user_roles r
    WHERE r.user_id = revoke_role.user_id AND r.role = role_name AND r.app IS NOT DISTINCT FROM revoke_role.app;
END;
$$;
