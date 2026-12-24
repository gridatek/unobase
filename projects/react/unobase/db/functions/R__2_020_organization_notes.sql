-- The notes of an organization (Better Auth's, docs/auth/plugins.md): for its members, by the table's policies, which ask
-- public.is_member. Requests can't read ub.members: that function is SECURITY DEFINER, run as the tables' owner.

-- Exposed at POST /api/rpc/add_organization_note
CREATE OR REPLACE FUNCTION fn.add_organization_note(organization_id uuid, note text)
RETURNS public.organization_notes
LANGUAGE sql
AS $$
    INSERT INTO public.organization_notes (organization_id, user_id, note)
    VALUES (add_organization_note.organization_id, ub.user_id(), add_organization_note.note) RETURNING *
$$;

COMMENT ON FUNCTION fn.add_organization_note(uuid, text) IS 'Adds a note to an organization of mine.';

-- Exposed at POST /api/rpc/organization_notes
CREATE OR REPLACE FUNCTION fn.organization_notes(organization_id uuid)
RETURNS SETOF public.organization_notes
LANGUAGE sql
STABLE
AS $$
    SELECT * FROM public.organization_notes n
    WHERE n.organization_id = organization_notes.organization_id ORDER BY n.created_at
$$;

COMMENT ON FUNCTION fn.organization_notes(uuid) IS 'The notes of an organization of mine, oldest first.';
