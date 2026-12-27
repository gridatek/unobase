-- An author's own posts, and nobody else's.
CREATE POLICY authors_edit ON public.posts FOR UPDATE
    USING (author_id = ub.user_id() AND ub.has_role('author'));
CREATE POLICY authors_delete ON public.posts FOR DELETE
    USING (author_id = ub.user_id() AND ub.has_role('author'));
