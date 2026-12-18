-- The company's admins, on the login server's page: the apps registered here, the users, and their roles in each app
-- (docs/auth/login-server.md, "Roles per app"). The admin role here is the login server's own (no app): it never reaches
-- the apps.

-- Exposed at POST /rpc/admin_apps — admins only.
DROP FUNCTION IF EXISTS public.admin_apps();
CREATE FUNCTION public.admin_apps()
RETURNS TABLE (client_id text, name text, trusted boolean, disabled boolean)
LANGUAGE plpgsql
STABLE
-- Reads ub_auth's tables: allowed by the check below.
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
    IF NOT ub_auth.has_role('admin') THEN
        RAISE EXCEPTION 'Only admins can see the apps' USING ERRCODE = '42501';
    END IF;
    RETURN QUERY
        SELECT c.client_id, coalesce(c.name, c.client_id), coalesce(c.skip_consent, false), coalesce(c.disabled, false)
        FROM ub_auth.oauth_clients c
        ORDER BY lower(coalesce(c.name, c.client_id));
END;
$$;

-- Hints for the generated types (docs/database/openapi.md, "Hints"): its columns are never null.
COMMENT ON FUNCTION public.admin_apps() IS E'Admins: the apps that log in here.\n@not-null';

-- Exposed at POST /rpc/admin_users — admins only.
DROP FUNCTION IF EXISTS public.admin_users(text);
CREATE FUNCTION public.admin_users(search text DEFAULT '')
-- app_roles: [{"app": "shop", "role": "admin"}, …]
RETURNS TABLE (id uuid, email text, app_roles jsonb)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
    IF NOT ub_auth.has_role('admin') THEN
        RAISE EXCEPTION 'Only admins can see the users' USING ERRCODE = '42501';
    END IF;
    RETURN QUERY
        SELECT u.id, u.email,
               coalesce((SELECT jsonb_agg(jsonb_build_object('app', r.app, 'role', r.role) ORDER BY r.app, r.role)
                         FROM ub_auth.user_roles r WHERE r.user_id = u.id AND r.app IS NOT NULL), '[]')
        FROM ub_auth.users u
        WHERE coalesce(search, '') = '' OR u.email ILIKE '%' || search || '%'
        ORDER BY u.email
        LIMIT 50;
END;
$$;

-- Hints for the generated types: its columns are never null, and app_roles' JSON.
COMMENT ON FUNCTION public.admin_users(text) IS E'Admins: up to 50 users (search: part of the address), with their roles in the apps.\n@not-null\n@schema app_roles {"type": "array", "items": {"type": "object", "properties": {"app": {"type": "string"}, "role": {"type": "string"}}, "required": ["app", "role"], "additionalProperties": false}}';

-- Exposed at POST /rpc/admin_set_app_role — admins only.
CREATE OR REPLACE FUNCTION public.admin_set_app_role(user_id uuid, app text, role_name text, granted boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
    IF NOT ub_auth.has_role('admin') THEN
        RAISE EXCEPTION 'Only admins can change roles' USING ERRCODE = '42501';
    END IF;
    IF app IS NULL THEN
        RAISE EXCEPTION 'A role in an app: name the app' USING ERRCODE = '22023';
    END IF;
    IF granted THEN
        PERFORM ub_auth.grant_role(admin_set_app_role.user_id, role_name, app);
    ELSE
        PERFORM ub_auth.revoke_role(admin_set_app_role.user_id, role_name, app);
    END IF;
END;
$$;

COMMENT ON FUNCTION public.admin_set_app_role(uuid, text, text, boolean) IS
    'Admins: gives (granted true) or takes away a role in one app; it reaches the app at its next token.';
