CREATE TABLE public.profiles (
    user_id        uuid        PRIMARY KEY REFERENCES ub.users (id) ON DELETE CASCADE,
    avatar_file_id uuid        REFERENCES ub.files (id) ON DELETE SET NULL,
    updated_at     timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.profiles IS 'A user''s profile.';
COMMENT ON COLUMN public.profiles.avatar_file_id IS
    'The profile picture: a public file, shown with client.storage.publicUrl(id). Null: none.';

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

CREATE POLICY own_profile ON public.profiles
    USING (user_id = ub.user_id())
    WITH CHECK (user_id = ub.user_id());
