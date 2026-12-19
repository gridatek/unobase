-- Exposed at POST, GET and QUERY /rpc/list_my_projects
-- It says whose rows it reads; the table's policy is a second lock (docs/auth/authentication.md, "Whose rows").
CREATE OR REPLACE FUNCTION public.list_my_projects()
RETURNS SETOF protected.projects
LANGUAGE sql
STABLE
AS $$
    SELECT * FROM protected.projects WHERE owner_id = ub_auth.user_id() ORDER BY created_at, id
$$;

-- @method: it only reads (STABLE), so it answers GET and QUERY too; POST stays its main method
-- (docs/get-started/backend.md, "Endpoints").
COMMENT ON FUNCTION public.list_my_projects() IS E'The projects of the logged-in user, oldest first.\n@method post, get, query';
