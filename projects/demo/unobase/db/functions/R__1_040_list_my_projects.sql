-- Exposed at POST /rpc/list_my_projects
-- No "WHERE owner_id = ..." needed: the RLS policy keeps only the current user's rows.
CREATE OR REPLACE FUNCTION public.list_my_projects()
RETURNS SETOF protected.projects
LANGUAGE sql
STABLE
AS $$
    SELECT * FROM protected.projects ORDER BY created_at, id
$$;

COMMENT ON FUNCTION public.list_my_projects() IS 'The projects of the logged-in user, oldest first.';
