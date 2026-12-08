-- Demo table: projects owned by users.

CREATE TABLE protected.projects (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id   uuid        NOT NULL REFERENCES ub_auth.users (id) ON DELETE CASCADE,
    name       text        NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX projects_owner_id_idx ON protected.projects (owner_id);
