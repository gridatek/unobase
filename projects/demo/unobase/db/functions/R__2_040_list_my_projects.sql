-- Exposed at POST, GET and QUERY /rpc/list_my_projects
-- No "WHERE owner_id = ..." needed: the RLS policy keeps only the current user's rows.
CREATE OR REPLACE FUNCTION public.list_my_projects()
RETURNS SETOF protected.projects
LANGUAGE sql
STABLE
AS $$
    SELECT * FROM protected.projects ORDER BY created_at, id
$$;

-- @method: it only reads (STABLE), so it answers GET and QUERY too; POST stays its main method
-- (docs/get-started/backend.md, "Endpoints").
COMMENT ON FUNCTION public.list_my_projects() IS E'The projects of the logged-in user, oldest first.\n@method post, get, query';
