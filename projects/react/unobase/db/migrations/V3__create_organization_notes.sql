-- Whether the current user is a member. Requests can't read ub.members: SECURITY DEFINER runs it as the tables' owner.
CREATE FUNCTION public.is_member(organization_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT EXISTS (SELECT 1 FROM ub.members m
                   WHERE m.organization_id = is_member.organization_id AND m.user_id = ub.user_id())
$$;

CREATE TABLE public.organization_notes (
    id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid        NOT NULL REFERENCES ub.organizations (id) ON DELETE CASCADE,
    user_id         uuid        REFERENCES ub.users (id) ON DELETE SET NULL,
    note            text        NOT NULL CHECK (length(trim(note)) BETWEEN 1 AND 200),
    created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX organization_notes_organization_id_idx ON public.organization_notes (organization_id, created_at);
CREATE INDEX organization_notes_user_id_idx ON public.organization_notes (user_id);

ALTER TABLE public.organization_notes ENABLE ROW LEVEL SECURITY;

CREATE POLICY members_read ON public.organization_notes FOR SELECT
    USING (public.is_member(organization_id));
CREATE POLICY members_write ON public.organization_notes FOR INSERT
    WITH CHECK (public.is_member(organization_id) AND user_id = ub.user_id());
