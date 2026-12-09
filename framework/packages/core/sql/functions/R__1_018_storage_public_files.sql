-- For the project's functions that keep a file id, e.g. a profile picture (docs/features/storage.md): request roles can't
-- read ub_storage.files, so they check through these functions. SECURITY DEFINER, and they answer only what is needed.
CREATE OR REPLACE FUNCTION ub_storage.is_my_public_file(file_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
    SELECT EXISTS (
        SELECT 1 FROM ub_storage.files f
        WHERE f.id = file_id AND f.owner_id = ub_auth.user_id() AND f.public
    )
$$;

-- A public file's path in the storage, for client.storage.publicUrl(path): e.g. a profile picture, anyone's (its
-- address is public anyway). Null for a private or unknown file. SECURITY DEFINER, like is_my_public_file.
CREATE OR REPLACE FUNCTION ub_storage.public_path(file_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
    SELECT f.path FROM ub_storage.files f WHERE f.id = file_id AND f.public
$$;
