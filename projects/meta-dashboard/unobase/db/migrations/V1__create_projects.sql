-- The projects, where their dashboards are, and who may open them. Written with SQL, by the owner of this database: no
-- request may change them, none of the policies below is for writing.
CREATE TABLE public.projects (
    id        text    PRIMARY KEY CHECK (id ~ '^[a-z][a-z0-9-]*$'),
    name      text    NOT NULL,
    own_login boolean NOT NULL DEFAULT false
);

COMMENT ON COLUMN public.projects.own_login IS 'It has its own users: its dashboard asks for its own login.';

CREATE TABLE public.environments (
    project_id text   NOT NULL REFERENCES public.projects (id) ON DELETE CASCADE,
    name       text   NOT NULL,
    url        text   NOT NULL CHECK (url ~ '^https?://'),
    added      bigint GENERATED ALWAYS AS IDENTITY,
    PRIMARY KEY (project_id, name)
);

COMMENT ON COLUMN public.environments.url IS 'Where its dashboard is.';
COMMENT ON COLUMN public.environments.added IS 'Their order on the page.';

-- Who sees a project. The admins of this page (ub.grant_role) see them all, without a row here.
CREATE TABLE public.project_admins (
    project_id text NOT NULL REFERENCES public.projects (id) ON DELETE CASCADE,
    user_id    uuid NOT NULL REFERENCES ub.users (id) ON DELETE CASCADE,
    PRIMARY KEY (project_id, user_id)
);

CREATE INDEX project_admins_user_id_idx ON public.project_admins (user_id);

ALTER TABLE public.project_admins ENABLE ROW LEVEL SECURITY;

CREATE POLICY project_admins_own ON public.project_admins FOR SELECT USING (user_id = ub.user_id());

ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;

CREATE POLICY projects_read ON public.projects FOR SELECT USING (
    ub.has_role('admin')
    OR EXISTS (SELECT FROM public.project_admins a WHERE a.project_id = projects.id AND a.user_id = ub.user_id())
);

ALTER TABLE public.environments ENABLE ROW LEVEL SECURITY;

-- Those of the projects that the user sees.
CREATE POLICY environments_read ON public.environments FOR SELECT USING (
    EXISTS (SELECT FROM public.projects p WHERE p.id = environments.project_id)
);
