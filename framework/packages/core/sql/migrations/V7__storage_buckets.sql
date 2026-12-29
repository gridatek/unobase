ALTER TABLE ub.files
    ALTER COLUMN owner_id DROP NOT NULL,
    ADD COLUMN bucket text,
    ADD COLUMN expires_at timestamptz,
    ADD COLUMN thumbnail_path text UNIQUE,
    ADD COLUMN thumbnail_size bigint,
    ADD COLUMN share_token uuid UNIQUE,
    ADD COLUMN share_until timestamptz,
    ADD CONSTRAINT thumbnail_pair CHECK ((thumbnail_path IS NULL) = (thumbnail_size IS NULL)),
    ADD CONSTRAINT application_file CHECK (owner_id IS NOT NULL OR (public AND expires_at IS NULL));

CREATE INDEX files_expire_idx ON ub.files (expires_at) WHERE expires_at IS NOT NULL;
