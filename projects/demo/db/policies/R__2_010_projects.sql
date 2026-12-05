-- Each user sees and changes only their own projects.
ALTER TABLE private.projects ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS own_projects ON private.projects;

CREATE POLICY own_projects ON private.projects
    USING (owner_id = ub_auth.user_id())
    WITH CHECK (owner_id = ub_auth.user_id());
