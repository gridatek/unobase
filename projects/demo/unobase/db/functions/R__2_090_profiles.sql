-- The demo's profile picture (docs/features/storage.md, "Example: a profile picture"): the frontend uploads a public file,
-- saves its id here, and binds avatar_url directly to the image on the page.
COMMENT ON COLUMN public.profiles.avatar_file_id IS 'Public file for this profile picture, or null when there is none.';
COMMENT ON COLUMN public.profile.avatar_url IS 'Public URL for this picture, or null when there is none.';

-- Exposed at POST /api/rpc/my_profile
CREATE OR REPLACE FUNCTION fn.my_profile()
RETURNS public.profile
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    profile public.profile;
BEGIN
    SELECT p.user_id, p.avatar_file_id, ub.public_url(p.avatar_file_id), p.updated_at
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

-- Exposed at POST /api/rpc/set_avatar — body: {"file_id": "<a public file of mine>"}, or {} to remove the picture.
CREATE OR REPLACE FUNCTION fn.set_avatar(file_id uuid DEFAULT NULL)
RETURNS public.profile
LANGUAGE plpgsql
AS $$
DECLARE
    saved public.profiles;
BEGIN
    IF file_id IS NOT NULL AND NOT ub.claim_upload(file_id, 'avatars') THEN
        RAISE EXCEPTION 'Choose a new upload from your avatars bucket. It may have expired or already been used.';
    END IF;

    INSERT INTO public.profiles (user_id, avatar_file_id)
    VALUES (ub.user_id(), file_id)
    ON CONFLICT (user_id) DO UPDATE SET avatar_file_id = EXCLUDED.avatar_file_id, updated_at = now()
    RETURNING * INTO saved;

    RETURN ROW(saved.user_id, saved.avatar_file_id, ub.public_url(saved.avatar_file_id), saved.updated_at);
END;
$$;

COMMENT ON FUNCTION fn.set_avatar(uuid) IS
    'Sets my profile picture: a new avatars upload (file_id), or none.';

-- The row lock taken by the upsert makes OLD the picture actually replaced, even with two tabs.
CREATE OR REPLACE FUNCTION public.remove_previous_avatar()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
    DELETE FROM ub.files WHERE id = OLD.avatar_file_id AND owner_id = OLD.user_id AND bucket = 'avatars';
    RETURN NULL;
END;
$$;

CREATE OR REPLACE TRIGGER remove_previous_avatar
    AFTER UPDATE OF avatar_file_id ON public.profiles
    FOR EACH ROW WHEN (OLD.avatar_file_id IS DISTINCT FROM NEW.avatar_file_id)
    EXECUTE FUNCTION public.remove_previous_avatar();
