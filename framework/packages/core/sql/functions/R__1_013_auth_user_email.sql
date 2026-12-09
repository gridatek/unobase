-- A user's email address, for the project's functions (docs/auth/authentication.md, "A user's email address").
-- Request roles can't read ub_auth.users: without this, a function showing an address had to be SECURITY DEFINER.
--
-- Answers (otherwise null):
--   - for the logged-in user themselves;
--   - for anyone, when the caller has role_name (e.g. 'admin'): ub_auth.user_email(o.user_id, 'admin');
--   - for anyone, outside a request (no request role: the backend's own account, a job without a user, a migration).
-- Null too for a user that doesn't exist.
CREATE OR REPLACE FUNCTION ub_auth.user_email(user_id uuid, role_name text DEFAULT NULL)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
    -- current_setting('role'): the request's role (SET LOCAL ROLE anon or authenticated), 'none' outside a request.
    -- A SECURITY DEFINER function changes current_user, not this setting.
    SELECT u.email
    FROM ub_auth.users u
    WHERE u.id = user_email.user_id
      AND (u.id = ub_auth.user_id()
           OR (role_name IS NOT NULL AND ub_auth.has_role(role_name))
           OR current_setting('role') = 'none')
$$;

COMMENT ON FUNCTION ub_auth.user_email(uuid, text) IS
    'A user''s email address: for themselves, a caller with role_name, or outside a request; null otherwise.';
