-- The demo's profile picture (docs/storage.md, "Example: a profile picture"): the frontend uploads a public file,
-- saves its id here, and shows it with client.storage.publicUrl(id), straight from the storage.

-- Exposed at POST /rpc/my_profile
CREATE OR REPLACE FUNCTION public.my_profile()
RETURNS private.profiles
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    profile private.profiles;
BEGIN
    IF auth.user_id() IS NULL THEN
        RAISE EXCEPTION 'You must be logged in to see your profile' USING ERRCODE = '42501';
    END IF;
    -- RLS: only the current user's row.
    SELECT * INTO profile FROM private.profiles;
    IF NOT FOUND THEN
        -- Not saved yet: a profile without a picture.
        profile := ROW(auth.user_id(), NULL, now());
    END IF;
    RETURN profile;
END;
$$;

COMMENT ON FUNCTION public.my_profile() IS 'The logged-in user''s profile (no picture until they set one).';

-- Exposed at POST /rpc/set_avatar — body: {"file_id": "<a public file of mine>"}, or null to remove the picture.
CREATE OR REPLACE FUNCTION public.set_avatar(file_id uuid)
RETURNS private.profiles
LANGUAGE plpgsql
AS $$
DECLARE
    saved private.profiles;
BEGIN
    IF auth.user_id() IS NULL THEN
        RAISE EXCEPTION 'You must be logged in to set a profile picture' USING ERRCODE = '42501';
    END IF;
    IF file_id IS NOT NULL AND NOT storage.is_my_public_file(file_id) THEN
        RAISE EXCEPTION 'The profile picture must be a public file you uploaded';
    END IF;

    INSERT INTO private.profiles (user_id, avatar_file_id)
    VALUES (auth.user_id(), file_id)
    ON CONFLICT (user_id) DO UPDATE SET avatar_file_id = EXCLUDED.avatar_file_id, updated_at = now()
    RETURNING * INTO saved;

    RETURN saved;
END;
$$;

COMMENT ON FUNCTION public.set_avatar(uuid) IS
    'Sets my profile picture: a public file I uploaded (file_id), or none (null).';
