-- Current user's id for this request, or NULL if not logged in.
-- Set by the backend for each request (transaction-local), used by functions and RLS policies.
CREATE OR REPLACE FUNCTION ub_auth.user_id()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
    SELECT nullif(current_setting('app.user_id', true), '')::uuid
$$;
