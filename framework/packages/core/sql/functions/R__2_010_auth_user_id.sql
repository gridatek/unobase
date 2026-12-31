-- Current user's id for this request, or NULL if not logged in.
-- Set by the backend for each request (transaction-local), used by functions and RLS policies.
CREATE OR REPLACE FUNCTION ub.user_id()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
    SELECT nullif(current_setting('app.user_id', true), '')::uuid
$$;

-- The admin who is acting as this user (docs/features/admin.md, "Act as a user"), or null.
CREATE OR REPLACE FUNCTION ub.impersonated_by()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
    SELECT nullif(current_setting('app.impersonated_by', true), '')::uuid
$$;

-- True when a user is logged in. For RLS policies and functions:
--   CREATE POLICY products_read ON public.products FOR SELECT USING (ub.is_authenticated());
CREATE OR REPLACE FUNCTION ub.is_authenticated()
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
    SELECT ub.user_id() IS NOT NULL
$$;

-- True for a visitor's request: nobody is logged in. False outside a request (the backend's own account, a job of the
-- system, a migration), where ub.user_id() is null too. A SECURITY DEFINER function doesn't change the setting 'role'.
CREATE OR REPLACE FUNCTION ub.is_anonymous()
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
    SELECT NOT ub.is_authenticated() AND current_setting('role') = 'ub_caller'
$$;

-- True when the request's session passed a second step: a two-factor code, or a passkey login (docs/auth/two-factor.md).
-- For functions and policies that need it, e.g. only for one action:
--   IF NOT ub.two_factor() THEN RAISE EXCEPTION 'This needs two-factor' USING ERRCODE = '42501'; END IF;
CREATE OR REPLACE FUNCTION ub.two_factor()
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
    SELECT coalesce(nullif(current_setting('app.two_factor', true), '')::boolean, false)
$$;
