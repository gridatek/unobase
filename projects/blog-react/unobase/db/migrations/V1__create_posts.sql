CREATE TABLE public.posts (
    slug         text        PRIMARY KEY CHECK (slug ~ '^[a-z0-9-]{1,80}$'),
    title        text        NOT NULL,
    body         text        NOT NULL,
    published_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.posts ENABLE ROW LEVEL SECURITY;
CREATE POLICY anyone_reads ON public.posts FOR SELECT USING (true);
