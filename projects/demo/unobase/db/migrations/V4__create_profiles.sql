-- Demo table: one profile per user, with a profile picture (docs/storage.md, "Example: a profile picture").

CREATE TABLE private.profiles (
    user_id        uuid        PRIMARY KEY REFERENCES ub_auth.users (id) ON DELETE CASCADE,
    -- A public file: browsers read it straight from the storage. Deleting the file removes the picture.
    avatar_file_id uuid        REFERENCES ub_storage.files (id) ON DELETE SET NULL,
    updated_at     timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE private.profiles IS 'A user''s profile.';
COMMENT ON COLUMN private.profiles.avatar_file_id IS
    'The profile picture: a public file, shown with client.storage.publicUrl(id). Null: none.';
