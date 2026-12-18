-- The demo's profile picture (docs/features/storage.md, "Example: a profile picture"): the frontend uploads a public file,
-- saves its id here, and shows it with client.storage.publicUrl(avatar_path), straight from the storage.

-- They returned protected.profiles before (V10__profile_avatar_path.sql): a new return type needs a new function.
DROP FUNCTION IF EXISTS public.my_profile();
DROP FUNCTION IF EXISTS public.set_avatar(uuid);

-- Exposed at POST /rpc/my_profile
CREATE FUNCTION public.my_profile()
RETURNS protected.profile_view
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    profile protected.profile_view;
BEGIN
    IF ub_auth.user_id() IS NULL THEN
        RAISE EXCEPTION 'You must be logged in to see your profile' USING ERRCODE = '42501';
    END IF;
    -- RLS: only the current user's row.
    SELECT p.user_id, p.avatar_file_id, ub_storage.public_path(p.avatar_file_id), p.updated_at
    INTO profile
    FROM protected.profiles p;
    IF NOT FOUND THEN
        -- Not saved yet: a profile without a picture.
        profile := ROW(ub_auth.user_id(), NULL, NULL, now());
    END IF;
    RETURN profile;
END;
$$;

COMMENT ON FUNCTION public.my_profile() IS 'The logged-in user''s profile (no picture until they set one).';

-- Exposed at POST /rpc/set_avatar — body: {"file_id": "<a public file of mine>"}, or null to remove the picture.
CREATE FUNCTION public.set_avatar(file_id uuid)
RETURNS protected.profile_view
LANGUAGE plpgsql
AS $$
DECLARE
    saved protected.profiles;
BEGIN
    IF ub_auth.user_id() IS NULL THEN
        RAISE EXCEPTION 'You must be logged in to set a profile picture' USING ERRCODE = '42501';
    END IF;
    IF file_id IS NOT NULL AND NOT ub_storage.is_my_public_file(file_id) THEN
        RAISE EXCEPTION 'The profile picture must be a public file you uploaded';
    END IF;

    INSERT INTO protected.profiles (user_id, avatar_file_id)
    VALUES (ub_auth.user_id(), file_id)
    ON CONFLICT (user_id) DO UPDATE SET avatar_file_id = EXCLUDED.avatar_file_id, updated_at = now()
    RETURNING * INTO saved;

    RETURN ROW(saved.user_id, saved.avatar_file_id, ub_storage.public_path(saved.avatar_file_id), saved.updated_at);
END;
$$;

COMMENT ON FUNCTION public.set_avatar(uuid) IS
    'Sets my profile picture: a public file I uploaded (file_id), or none (null).';
