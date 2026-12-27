CREATE TABLE ub.files (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id     uuid        NOT NULL REFERENCES ub.users (id) ON DELETE CASCADE,
    name         text        NOT NULL,
    path         text        NOT NULL UNIQUE,
    store        text        NOT NULL,
    size         bigint      NOT NULL,
    content_type text        NOT NULL,
    public       boolean     NOT NULL DEFAULT false,
    created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX files_owner_id_idx ON ub.files (owner_id);

CREATE TABLE ub.deleted_files (
    path      text        PRIMARY KEY,
    store     text        NOT NULL,
    remove_at timestamptz NOT NULL DEFAULT now()
);
