-- The notes.

-- Exposed at POST /api/rpc/add_note
CREATE OR REPLACE FUNCTION fn.add_note(note text)
RETURNS public.notes
LANGUAGE sql
AS $$
    INSERT INTO public.notes (user_id, note) VALUES (ub.user_id(), add_note.note) RETURNING *
$$;

COMMENT ON FUNCTION fn.add_note(text) IS 'Adds a note of mine.';

-- Exposed at POST /api/rpc/my_notes
CREATE OR REPLACE FUNCTION fn.my_notes()
RETURNS SETOF public.notes
LANGUAGE sql
STABLE
AS $$
    SELECT * FROM public.notes n WHERE n.user_id = ub.user_id() ORDER BY n.created_at
$$;

COMMENT ON FUNCTION fn.my_notes() IS 'My notes, oldest first.';
