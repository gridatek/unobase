CREATE TYPE protected.profile AS (
    user_id        uuid,
    avatar_file_id uuid,
    avatar_path    text,
    updated_at     timestamptz
);

COMMENT ON COLUMN protected.profile.avatar_file_id IS 'The profile picture: a public file. Null: none.';
COMMENT ON COLUMN protected.profile.avatar_path IS
    'The picture''s path in the storage: shown with client.storage.publicUrl(path). Null: none.';
