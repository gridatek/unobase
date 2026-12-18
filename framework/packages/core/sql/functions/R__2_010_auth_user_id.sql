-- Current user's id for this request, or NULL if not logged in.
-- Set by the backend for each request (transaction-local), used by functions and RLS policies.
CREATE OR REPLACE FUNCTION ub_auth.user_id()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
    SELECT nullif(current_setting('app.user_id', true), '')::uuid
$$;

-- True when the request's session passed a second step: a two-factor code, or a passkey login (docs/auth/two-factor.md).
-- For functions and policies that need it, e.g. only for one action:
--   IF NOT ub_auth.two_factor() THEN RAISE EXCEPTION 'This needs two-factor' USING ERRCODE = '42501'; END IF;
CREATE OR REPLACE FUNCTION ub_auth.two_factor()
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
    SELECT coalesce(nullif(current_setting('app.two_factor', true), '')::boolean, false)
$$;
