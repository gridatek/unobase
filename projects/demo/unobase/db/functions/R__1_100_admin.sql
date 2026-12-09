-- An admin-only function (docs/auth/authentication.md, "Roles"): figures about the whole app, for users with the admin
-- role. The demo's local seed makes admin@demo.localhost an admin (db/seeds/local/R__4_010_admin.sql).

-- Exposed at POST /rpc/admin_overview
CREATE OR REPLACE FUNCTION public.admin_overview()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
-- Reads every user and project: allowed by the check below, not by RLS.
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
    IF NOT ub_auth.has_role('admin') THEN
        RAISE EXCEPTION 'Only admins can see the overview' USING ERRCODE = '42501';
    END IF;
    RETURN jsonb_build_object(
        'users', (SELECT count(*) FROM ub_auth.users),
        'projects', (SELECT count(*) FROM protected.projects));
END;
$$;

COMMENT ON FUNCTION public.admin_overview() IS 'Admins only: how many users and projects the app has.';
