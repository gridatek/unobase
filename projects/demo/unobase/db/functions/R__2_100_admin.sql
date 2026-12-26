-- An admin-only function (docs/auth/authentication.md, "Roles"): figures about the whole app, for users with the admin
-- role. The demo's local seed makes admin@demo.localhost an admin (db/seeds/local/R__4_010_admin.sql).

-- Exposed at POST /api/rpc/admin_overview
CREATE OR REPLACE FUNCTION fn.admin_overview()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
-- Reads every user and project: allowed by the check below, not by RLS.
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
    PERFORM ub.has_role_or_throw('admin');
    RETURN jsonb_build_object(
        'users', (SELECT count(*) FROM ub.users),
        'projects', (SELECT count(*) FROM public.projects));
END;
$$;

COMMENT ON FUNCTION fn.admin_overview() IS 'Admins only: how many users and projects the app has.';
