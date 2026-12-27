ALTER TABLE public.posts ADD COLUMN author_id uuid REFERENCES ub.users (id) ON DELETE SET NULL;
CREATE INDEX posts_author_id_idx ON public.posts (author_id);

-- With the role `author`, and in one's own name. api/posts.ts says so first, with a 403.
CREATE POLICY authors_write ON public.posts FOR INSERT
    WITH CHECK (author_id = ub.user_id() AND ub.has_role('author'));
