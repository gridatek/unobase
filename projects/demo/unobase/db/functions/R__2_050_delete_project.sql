-- Exposed at POST /api/rpc/delete_project — body: {"project_id": "..."}
-- Returns true if a project was deleted. The id comes from the browser, so the owner is checked with it.
CREATE OR REPLACE FUNCTION fn.delete_project(project_id uuid)
RETURNS boolean
LANGUAGE sql
AS $$
    WITH deleted AS (
        DELETE FROM public.projects WHERE id = project_id AND owner_id = ub.user_id() RETURNING 1
    )
    SELECT count(*) > 0 FROM deleted
$$;

COMMENT ON FUNCTION fn.delete_project(uuid) IS E'Deletes one of my projects.\nReturns false if there is no such project, or it belongs to someone else.';
