CREATE TABLE public.notes (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid        NOT NULL REFERENCES ub.users (id) ON DELETE CASCADE,
    note       text        NOT NULL CHECK (length(trim(note)) BETWEEN 1 AND 200),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX notes_user_id_idx ON public.notes (user_id, created_at);

ALTER TABLE public.notes ENABLE ROW LEVEL SECURITY;

CREATE POLICY own_notes ON public.notes
    USING (user_id = ub.user_id())
    WITH CHECK (user_id = ub.user_id());
