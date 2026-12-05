-- Exposed at POST /rpc/create_project — body: {"project_name": "..."}
CREATE OR REPLACE FUNCTION public.create_project(project_name text)
RETURNS private.projects
LANGUAGE plpgsql
AS $$
DECLARE
    created private.projects;
BEGIN
    IF ub_auth.user_id() IS NULL THEN
        RAISE EXCEPTION 'You must be logged in to create a project' USING ERRCODE = '42501';
    END IF;

    INSERT INTO private.projects (owner_id, name)
    VALUES (ub_auth.user_id(), trim(project_name))
    RETURNING * INTO created;

    RETURN created;
END;
$$;

COMMENT ON FUNCTION public.create_project(text) IS 'Creates a project owned by the logged-in user.';
