-- Exposed at POST /rpc/create_project — body: {"projectName": "..."} (camelCase in JSON)
CREATE OR REPLACE FUNCTION public.create_project(project_name text)
RETURNS protected.projects
LANGUAGE plpgsql
AS $$
DECLARE
    created protected.projects;
BEGIN
    IF ub_auth.user_id() IS NULL THEN
        RAISE EXCEPTION 'You must be logged in to create a project' USING ERRCODE = '42501';
    END IF;

    INSERT INTO protected.projects (owner_id, name)
    VALUES (ub_auth.user_id(), trim(project_name))
    RETURNING * INTO created;

    RETURN created;
END;
$$;

COMMENT ON FUNCTION public.create_project(text) IS 'Creates a project owned by the logged-in user.';
