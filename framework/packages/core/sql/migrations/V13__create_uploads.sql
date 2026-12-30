-- Uploads in parts (docs/features/storage.md, "Large files"). The file's row is made once every part has arrived.
CREATE TABLE ub.uploads (
    id           uuid        PRIMARY KEY,
    owner_id     uuid        NOT NULL REFERENCES ub.users (id) ON DELETE CASCADE,
    name         text        NOT NULL,
    size         bigint      NOT NULL,
    content_type text        NOT NULL,
    public       boolean     NOT NULL,
    bucket       text,
    temporary    boolean     NOT NULL,
    store        text        NOT NULL,
    multipart_id text,
    received     bigint      NOT NULL DEFAULT 0,
    done         boolean     NOT NULL DEFAULT false,
    expires_at   timestamptz NOT NULL DEFAULT now() + interval '1 day'
);

CREATE INDEX uploads_owner_id_idx ON ub.uploads (owner_id);
CREATE INDEX uploads_expires_at_idx ON ub.uploads (expires_at);

ALTER TABLE ub.deleted_files ADD COLUMN multipart_id text;
