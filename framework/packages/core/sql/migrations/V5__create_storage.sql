CREATE SCHEMA IF NOT EXISTS ub_storage;

CREATE TABLE ub_storage.files (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id     uuid        NOT NULL REFERENCES ub_auth.users (id) ON DELETE CASCADE,
    name         text        NOT NULL,
    path         text        NOT NULL,
    size         bigint      NOT NULL,
    content_type text        NOT NULL,
    public       boolean     NOT NULL DEFAULT false,
    created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX files_owner_id_idx ON ub_storage.files (owner_id);
