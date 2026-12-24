-- Exposed at POST, GET and QUERY /api/rpc/list_my_projects
-- It says whose rows it reads; the table's policy is a second lock (docs/auth/authentication.md, "Whose rows").
CREATE OR REPLACE FUNCTION fn.list_my_projects()
RETURNS SETOF public.projects
LANGUAGE sql
STABLE
AS $$
    SELECT * FROM public.projects WHERE owner_id = ub.user_id() ORDER BY created_at, id
$$;

-- @method: it only reads (STABLE), so it answers GET and QUERY too; POST stays its main method
-- (docs/get-started/backend.md, "Endpoints").
COMMENT ON FUNCTION fn.list_my_projects() IS E'The projects of the logged-in user, oldest first.\n@method post, get, query';
