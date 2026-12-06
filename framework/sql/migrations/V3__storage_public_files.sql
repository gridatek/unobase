-- Public files (framework migration: never edited once released, see docs/migrations.md). See docs/storage.md.

ALTER TABLE ub_storage.files ADD COLUMN public boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN ub_storage.files.public IS 'In the public store: anyone can read it, without logging in.';
