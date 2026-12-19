-- Exposed at POST /rpc/create_project — body: {"project_name": "..."}
CREATE OR REPLACE FUNCTION public.create_project(project_name text)
RETURNS protected.projects
LANGUAGE sql
AS $$
    INSERT INTO protected.projects (owner_id, name)
    VALUES (ub_auth.user_id(), trim(project_name))
    RETURNING *
$$;

COMMENT ON FUNCTION public.create_project(text) IS 'Creates a project owned by the logged-in user.';
