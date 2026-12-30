-- Links to private files that work without a login, until a time (docs/features/storage.md). Signed, not saved: a list
-- can have one per row, in a function that only reads.
COMMENT ON TABLE ub.storage_key
    IS 'Signs the temporary links to files. Another key ends them all: UPDATE ub.storage_key SET key = DEFAULT.';

-- For the backend, which checks it, and temporary_url(): requests can't read the key. With the key on both sides, as
-- HMAC does; the text it signs always has the same length.
CREATE OR REPLACE FUNCTION ub.file_signature(file_id uuid, until bigint)
RETURNS text
LANGUAGE sql STABLE
AS $$
    SELECT encode(sha256(k.key || sha256(k.key || uuid_send(file_id) || int8send(until))), 'hex') FROM ub.storage_key k
$$;

-- In a request: of the caller's own files, else null. As the application (ub.db.asSystem, a job of the system), or in a
-- SECURITY DEFINER function: of any file, for code that has checked who asks.
CREATE OR REPLACE FUNCTION ub.temporary_url(file_id uuid, seconds integer)
RETURNS text
LANGUAGE plpgsql STABLE
AS $$
DECLARE
    until bigint;
BEGIN
    IF seconds IS NULL OR seconds < 1 THEN
        RAISE EXCEPTION 'For how many seconds the link works: at least 1, got %', coalesce(seconds::text, 'null')
            USING ERRCODE = '22023';
    END IF;
    IF current_user = 'ub_caller' THEN
        RETURN ub.my_temporary_url(file_id, seconds);
    END IF;
    -- Earlier work in this transaction must not shorten the link's lifetime.
    until := ceil(extract(epoch FROM statement_timestamp())) + seconds;
    RETURN (
        SELECT coalesce(current_setting('app.backend_url', true), '') || '/api/storage/temporary/' || f.id
               || '?until=' || until || '&signature=' || ub.file_signature(f.id, until)
        FROM ub.files f WHERE f.id = file_id
    );
END
$$;

-- What temporary_url() does in a request. SECURITY DEFINER: requests can't read ub.files.
CREATE OR REPLACE FUNCTION ub.my_temporary_url(file_id uuid, seconds integer)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
    SELECT ub.temporary_url(f.id, seconds) FROM ub.files f WHERE f.id = file_id AND f.owner_id = ub.user_id()
$$;
