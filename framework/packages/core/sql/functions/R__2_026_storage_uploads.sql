-- A temporary upload is consumed exactly once, by the uploader, in the intended bucket.
-- If the caller's transaction rolls back it will still expire.
CREATE OR REPLACE FUNCTION ub.claim_upload(file_id uuid, expected_bucket text, application_owned boolean DEFAULT false)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
    UPDATE ub.files SET expires_at = NULL,
        owner_id = CASE WHEN application_owned THEN NULL ELSE owner_id END
    WHERE id = file_id AND owner_id = ub.user_id() AND bucket = expected_bucket
      AND expires_at > clock_timestamp() AND (public OR NOT application_owned);
    RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION ub.thumbnail_path(file_id uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
    SELECT coalesce(f.thumbnail_path, f.path) FROM ub.files f WHERE f.id = file_id AND f.public
$$;
