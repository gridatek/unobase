-- The wishlist.

-- Exposed at POST /api/rpc/add_wish
CREATE OR REPLACE FUNCTION fn.add_wish(wish text)
RETURNS public.wishes
LANGUAGE sql
AS $$
    INSERT INTO public.wishes (user_id, wish) VALUES (ub.user_id(), add_wish.wish) RETURNING *
$$;

COMMENT ON FUNCTION fn.add_wish(text) IS 'Adds a wish to my list.';

-- Exposed at POST /api/rpc/my_wishes
CREATE OR REPLACE FUNCTION fn.my_wishes()
RETURNS SETOF public.wishes
LANGUAGE sql
STABLE
AS $$
    SELECT * FROM public.wishes w WHERE w.user_id = ub.user_id() ORDER BY w.created_at
$$;

COMMENT ON FUNCTION fn.my_wishes() IS 'My wishes, oldest first.';
