CREATE TABLE protected.wishes (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid        NOT NULL REFERENCES ub_auth.users (id) ON DELETE CASCADE,
    wish       text        NOT NULL CHECK (length(trim(wish)) BETWEEN 1 AND 200),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX wishes_user_id_idx ON protected.wishes (user_id, created_at);

ALTER TABLE protected.wishes ENABLE ROW LEVEL SECURITY;

CREATE POLICY own_wishes ON protected.wishes
    USING (user_id = ub_auth.user_id())
    WITH CHECK (user_id = ub_auth.user_id());
