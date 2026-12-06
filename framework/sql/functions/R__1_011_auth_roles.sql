-- App roles in SQL (docs/authentication.md, "Roles"): check them in functions and policies, give them from SQL.
-- In external mode (docs/external-auth.md), the roles come from the request's access token instead: the backend sets
-- app.roles (a JSON array) for the transaction, and ub_auth.user_roles is not used.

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
        ELSE EXISTS (SELECT 1 FROM ub_auth.user_roles r WHERE r.user_id = ub_auth.user_id() AND r.role = role_name)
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
              FROM ub_auth.user_roles r WHERE r.user_id = ub_auth.user_id())
    END
$$;

-- Raises for a user of external mode (docs/external-auth.md): a copy of a login server's account, whose roles come
-- from its tokens. Used by grant_role and revoke_role.
CREATE OR REPLACE FUNCTION ub_auth.assert_local_roles(user_id uuid)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM ub_auth.accounts a
               WHERE a.user_id = assert_local_roles.user_id AND a.provider_id = 'external') THEN
        RAISE EXCEPTION 'This user''s roles come from the login server (docs/external-auth.md): change them there'
            USING ERRCODE = '22023';
    END IF;
END;
$$;

-- Gives a role to a user (nothing if they have it). From SQL only: a seed, a migration, psql, or a SECURITY DEFINER
-- function of the project that checks who may call it. Request roles can't run it: they can't write
-- ub_auth.user_roles (and /rpc exposes only the public schema).
--   SELECT ub_auth.grant_role(id, 'admin') FROM ub_auth.users WHERE email = 'me@example.com';
-- Not for the users of external mode: their roles come from the login server.
CREATE OR REPLACE FUNCTION ub_auth.grant_role(user_id uuid, role_name text)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM ub_auth.assert_local_roles(grant_role.user_id);
    INSERT INTO ub_auth.user_roles (user_id, role) VALUES (grant_role.user_id, role_name) ON CONFLICT DO NOTHING;
END;
$$;

-- Takes a role away from a user (nothing if they don't have it). Like ub_auth.grant_role, from SQL only.
CREATE OR REPLACE FUNCTION ub_auth.revoke_role(user_id uuid, role_name text)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM ub_auth.assert_local_roles(revoke_role.user_id);
    DELETE FROM ub_auth.user_roles r WHERE r.user_id = revoke_role.user_id AND r.role = role_name;
END;
$$;
