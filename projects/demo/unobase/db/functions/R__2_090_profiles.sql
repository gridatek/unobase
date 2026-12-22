-- The demo's profile picture (docs/features/storage.md, "Example: a profile picture"): the frontend uploads a public file,
-- saves its id here, and shows it with client.storage.publicUrl(avatar_path), straight from the storage.

-- They returned public.profiles before (V10__profile_avatar_path.sql): a new return type needs a new function.
DROP FUNCTION IF EXISTS fn.my_profile();
DROP FUNCTION IF EXISTS fn.set_avatar(uuid);

-- Exposed at POST /rpc/my_profile
CREATE FUNCTION fn.my_profile()
RETURNS public.profile
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    profile public.profile;
BEGIN
    SELECT p.user_id, p.avatar_file_id, ub.public_path(p.avatar_file_id), p.updated_at
    INTO profile
    FROM public.profiles p
    WHERE p.user_id = ub.user_id();
    IF NOT FOUND THEN
        -- Not saved yet: a profile without a picture.
        profile := ROW(ub.user_id(), NULL, NULL, now());
    END IF;
    RETURN profile;
END;
$$;

COMMENT ON FUNCTION fn.my_profile() IS 'The logged-in user''s profile (no picture until they set one).';

-- Exposed at POST /rpc/set_avatar — body: {"file_id": "<a public file of mine>"}, or null to remove the picture.
CREATE FUNCTION fn.set_avatar(file_id uuid)
RETURNS public.profile
LANGUAGE plpgsql
AS $$
DECLARE
    saved public.profiles;
BEGIN
    IF file_id IS NOT NULL AND NOT ub.is_my_public_file(file_id) THEN
        RAISE EXCEPTION 'The profile picture must be a public file you uploaded';
    END IF;

    INSERT INTO public.profiles (user_id, avatar_file_id)
    VALUES (ub.user_id(), file_id)
    ON CONFLICT (user_id) DO UPDATE SET avatar_file_id = EXCLUDED.avatar_file_id, updated_at = now()
    RETURNING * INTO saved;

    RETURN ROW(saved.user_id, saved.avatar_file_id, ub.public_path(saved.avatar_file_id), saved.updated_at);
END;
$$;

COMMENT ON FUNCTION fn.set_avatar(uuid) IS
    'Sets my profile picture: a public file I uploaded (file_id), or none (null).';
