CREATE TABLE public.wishes (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid        NOT NULL REFERENCES ub.users (id) ON DELETE CASCADE,
    wish       text        NOT NULL CHECK (length(trim(wish)) BETWEEN 1 AND 200),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX wishes_user_id_idx ON public.wishes (user_id, created_at);

ALTER TABLE public.wishes ENABLE ROW LEVEL SECURITY;

CREATE POLICY own_wishes ON public.wishes
    USING (user_id = ub.user_id())
    WITH CHECK (user_id = ub.user_id());
