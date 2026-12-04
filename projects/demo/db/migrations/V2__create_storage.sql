-- Storage table (starter migration — owned by the project, change freely).
-- See docs/storage.md.

CREATE SCHEMA IF NOT EXISTS storage;

CREATE TABLE storage.files (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id     uuid        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
    name         text        NOT NULL,
    path         text        NOT NULL,
    size         bigint      NOT NULL,
    content_type text        NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX files_owner_id_idx ON storage.files (owner_id);
