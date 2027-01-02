-- Exposed at POST /api/rpc/my_projects
CREATE OR REPLACE FUNCTION fn.my_projects()
RETURNS TABLE (id text, name text, own_login boolean, environments public.environments[])
LANGUAGE sql
STABLE
AS $$
    SELECT p.id, p.name, p.own_login,
           ARRAY(SELECT e FROM public.environments e WHERE e.project_id = p.id ORDER BY e.added)
    FROM public.projects p
    ORDER BY p.name
$$;

COMMENT ON FUNCTION fn.my_projects() IS E'The projects whose dashboards the user may open, with their environments.\n@notNull';
