-- Exposed at POST /rpc/delete_project — body: {"projectId": "..."} (camelCase in JSON)
-- Returns true if a project was deleted. RLS prevents deleting other users' projects.
CREATE OR REPLACE FUNCTION public.delete_project(project_id uuid)
RETURNS boolean
LANGUAGE sql
AS $$
    WITH deleted AS (
        DELETE FROM protected.projects WHERE id = project_id RETURNING 1
    )
    SELECT count(*) > 0 FROM deleted
$$;

COMMENT ON FUNCTION public.delete_project(uuid) IS E'Deletes one of my projects.\nReturns false if there is no such project, or it belongs to someone else.';
