ALTER TABLE public.projects ADD COLUMN summary text;

COMMENT ON COLUMN public.projects.summary IS 'Filled in the background shortly after the project is created (a job). Null until then.';
