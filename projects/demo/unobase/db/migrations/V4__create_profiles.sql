CREATE TABLE protected.profiles (
    user_id        uuid        PRIMARY KEY REFERENCES ub_auth.users (id) ON DELETE CASCADE,
    avatar_file_id uuid        REFERENCES ub_storage.files (id) ON DELETE SET NULL,
    updated_at     timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE protected.profiles IS 'A user''s profile.';
COMMENT ON COLUMN protected.profiles.avatar_file_id IS
    'The profile picture: a public file, shown with client.storage.publicUrl(id). Null: none.';

ALTER TABLE protected.profiles ENABLE ROW LEVEL SECURITY;

CREATE POLICY own_profile ON protected.profiles
    USING (user_id = ub_auth.user_id())
    WITH CHECK (user_id = ub_auth.user_id());
