-- The wishlist.

-- Exposed at POST /rpc/add_wish
CREATE OR REPLACE FUNCTION public.add_wish(wish text)
RETURNS private.wishes
LANGUAGE plpgsql
AS $$
DECLARE
    added private.wishes;
BEGIN
    IF ub_auth.user_id() IS NULL THEN
        RAISE EXCEPTION 'You must be logged in' USING ERRCODE = '42501';
    END IF;
    INSERT INTO private.wishes (user_id, wish) VALUES (ub_auth.user_id(), add_wish.wish) RETURNING * INTO added;
    RETURN added;
END;
$$;

COMMENT ON FUNCTION public.add_wish(text) IS 'Adds a wish to my list.';

-- Exposed at POST /rpc/my_wishes
CREATE OR REPLACE FUNCTION public.my_wishes()
RETURNS SETOF private.wishes
LANGUAGE sql
STABLE
AS $$
    SELECT * FROM private.wishes w WHERE w.user_id = ub_auth.user_id() ORDER BY w.created_at
$$;

COMMENT ON FUNCTION public.my_wishes() IS 'My wishes, oldest first.';
