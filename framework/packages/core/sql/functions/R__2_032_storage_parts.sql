COMMENT ON TABLE ub.uploads
    IS 'Uploads in parts: those in progress, and for a day those that ended. See docs/features/storage.md.';
COMMENT ON COLUMN ub.uploads.id IS 'The id of the file, once it is whole, and its path.';
COMMENT ON COLUMN ub.uploads.temporary IS 'The file will have to be claimed: its bucket is temporary.';
COMMENT ON COLUMN ub.uploads.multipart_id IS 'What S3 calls the upload. Null on a disk.';
COMMENT ON COLUMN ub.uploads.received IS 'The bytes kept so far.';
COMMENT ON COLUMN ub.uploads.done IS 'The file is in ub.files.';
COMMENT ON COLUMN ub.deleted_files.multipart_id IS 'The upload in parts to end too (ub.uploads).';

-- An upload that goes before its end (its time, its owner's account, the app that cancels it): its content goes too, as a
-- deleted file's (ub.keep_deleted_files).
CREATE OR REPLACE FUNCTION ub.keep_unfinished_uploads()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
    INSERT INTO ub.deleted_files (path, store, multipart_id)
    SELECT CAST(id AS text), store, multipart_id FROM deleted WHERE NOT done
    ON CONFLICT DO NOTHING;
    IF FOUND THEN
        PERFORM pg_notify('unobase_deleted_files', '');
    END IF;
    RETURN NULL;
END
$$;

CREATE OR REPLACE TRIGGER keep_unfinished_uploads
    AFTER DELETE ON ub.uploads
    REFERENCING OLD TABLE AS deleted
    FOR EACH STATEMENT EXECUTE FUNCTION ub.keep_unfinished_uploads();
