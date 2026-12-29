-- The configured public bucket, CDN or backend route belongs to this transaction.
-- Outside the backend a relative URL works on the API's own origin. Private or missing paths stay null.
CREATE OR REPLACE FUNCTION ub.public_url(file_id uuid)
RETURNS text
LANGUAGE sql STABLE
AS $$
    SELECT coalesce(nullif(current_setting('app.storage_url', true), ''), '/api/storage/public')
           || '/' || ub.public_path(file_id)
$$;

CREATE OR REPLACE FUNCTION ub.thumbnail_url(file_id uuid)
RETURNS text
LANGUAGE sql STABLE
AS $$
    SELECT coalesce(nullif(current_setting('app.storage_url', true), ''), '/api/storage/public')
           || '/' || ub.thumbnail_path(file_id)
$$;
