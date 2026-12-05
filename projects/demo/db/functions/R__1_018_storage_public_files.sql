-- For the project's functions that keep a file id, e.g. a profile picture (docs/storage.md): request roles can't
-- read storage.files, so they check through this function. SECURITY DEFINER, and it only answers yes or no.
CREATE OR REPLACE FUNCTION storage.is_my_public_file(file_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
    SELECT EXISTS (
        SELECT 1 FROM storage.files f
        WHERE f.id = file_id AND f.owner_id = auth.user_id() AND f.public
    )
$$;
