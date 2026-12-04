-- Exposed at POST /rpc/delete_project — body: {"project_id": "..."}
-- Returns true if a project was deleted. RLS prevents deleting other users' projects.
CREATE OR REPLACE FUNCTION public.delete_project(project_id uuid)
RETURNS boolean
LANGUAGE sql
AS $$
    WITH deleted AS (
        DELETE FROM private.projects WHERE id = project_id RETURNING 1
    )
    SELECT count(*) > 0 FROM deleted
$$;
