ALTER TABLE protected.projects ADD COLUMN summary text;

COMMENT ON COLUMN protected.projects.summary IS 'Filled in the background shortly after the project is created (a job). Null until then.';
