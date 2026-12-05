-- App roles in SQL (docs/authentication.md, "Roles"): check them in functions and policies, give them from SQL.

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
    SELECT EXISTS (SELECT 1 FROM ub_auth.user_roles r WHERE r.user_id = ub_auth.user_id() AND r.role = role_name)
$$;

-- The logged-in user's roles, sorted (empty when not logged in).
CREATE OR REPLACE FUNCTION ub_auth.roles()
RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
    SELECT coalesce(array_agg(r.role ORDER BY r.role), '{}')
    FROM ub_auth.user_roles r
    WHERE r.user_id = ub_auth.user_id()
$$;

-- Gives a role to a user (nothing if they have it). From SQL only: a seed, a migration, psql, or a SECURITY DEFINER
-- function of the project that checks who may call it. Request roles can't run it: they can't write
-- ub_auth.user_roles (and /rpc exposes only the public schema).
--   SELECT ub_auth.grant_role(id, 'admin') FROM ub_auth.users WHERE email = 'me@example.com';
CREATE OR REPLACE FUNCTION ub_auth.grant_role(user_id uuid, role_name text)
RETURNS void
LANGUAGE sql
AS $$
    INSERT INTO ub_auth.user_roles (user_id, role) VALUES (user_id, role_name) ON CONFLICT DO NOTHING
$$;

-- Takes a role away from a user (nothing if they don't have it). Like ub_auth.grant_role, from SQL only.
CREATE OR REPLACE FUNCTION ub_auth.revoke_role(user_id uuid, role_name text)
RETURNS void
LANGUAGE sql
AS $$
    DELETE FROM ub_auth.user_roles r WHERE r.user_id = revoke_role.user_id AND r.role = role_name
$$;
