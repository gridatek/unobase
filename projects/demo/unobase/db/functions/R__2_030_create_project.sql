-- Exposed at POST /api/rpc/create_project — body: {"project_name": "..."}
CREATE OR REPLACE FUNCTION fn.create_project(project_name text)
RETURNS public.projects
LANGUAGE sql
AS $$
    INSERT INTO public.projects (owner_id, name)
    VALUES (ub.user_id(), trim(project_name))
    RETURNING *
$$;

COMMENT ON FUNCTION fn.create_project(text) IS 'Creates a project owned by the logged-in user.';
