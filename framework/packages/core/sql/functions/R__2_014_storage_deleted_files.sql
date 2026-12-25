-- A file's content is in the storage, not here: whoever deletes its row (its owner, their account's deletion, SQL), its
-- path is kept in ub.deleted_files until the backend has removed the content (docs/features/storage.md). SECURITY
-- DEFINER: whatever the rights of who deletes it.
CREATE OR REPLACE FUNCTION ub.keep_deleted_files()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
    INSERT INTO ub.deleted_files (path, public) SELECT path, public FROM deleted
    ON CONFLICT DO NOTHING;
    PERFORM pg_notify('unobase_deleted_files', '');
    RETURN NULL;
END
$$;

CREATE OR REPLACE TRIGGER keep_deleted_files
    AFTER DELETE ON ub.files
    REFERENCING OLD TABLE AS deleted
    FOR EACH STATEMENT EXECUTE FUNCTION ub.keep_deleted_files();
