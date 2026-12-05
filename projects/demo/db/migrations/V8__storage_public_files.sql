-- Public files (starter migration — owned by the project, change freely). See docs/storage.md.

ALTER TABLE ub_storage.files ADD COLUMN public boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN ub_storage.files.public IS 'In the public store: anyone can read it, without logging in.';
