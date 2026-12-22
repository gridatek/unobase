CREATE TABLE public.projects (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id   uuid        NOT NULL REFERENCES ub.users (id) ON DELETE CASCADE,
    name       text        NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX projects_owner_id_idx ON public.projects (owner_id);

ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;

CREATE POLICY own_projects ON public.projects
    USING (owner_id = ub.user_id())
    WITH CHECK (owner_id = ub.user_id());
