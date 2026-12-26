-- Orders: placing one sends a confirmation email (a background job, docs/features/email.md); an admin changing its status
-- tells the buyer at once (an event on their own channel, docs/features/realtime.md) and by email.

-- What the order functions answer: a view, with the caller's rights, as the catalog. The buyer's address is for the buyer
-- or an admin: ub.user_email (requests cannot read ub.users).
CREATE OR REPLACE VIEW public.order_lines WITH (security_invoker = true) AS
    SELECT o.id, o.product_id, p.name AS product_name, o.quantity, o.quantity * p.price_cents AS total_cents, o.status,
           ub.user_email(o.user_id, 'admin') AS buyer_email, o.created_at, o.updated_at
    FROM public.orders o
    JOIN public.products p ON p.id = o.product_id;

COMMENT ON VIEW public.order_lines IS 'The orders, with their product.';
-- PostgreSQL can't tell for a computed column (docs/database/types.md).
COMMENT ON COLUMN public.order_lines.total_cents IS '@notNull';

-- Exposed at POST /api/rpc/place_order
CREATE OR REPLACE FUNCTION fn.place_order(product_id uuid, quantity integer DEFAULT 1)
RETURNS public.order_lines
LANGUAGE plpgsql
AS $$
DECLARE
    placed public.orders;
    line public.order_lines;
BEGIN
    INSERT INTO public.orders (user_id, product_id, quantity)
    VALUES (ub.user_id(), place_order.product_id, place_order.quantity)
    RETURNING * INTO placed;
    SELECT * INTO line FROM public.order_lines l WHERE l.id = placed.id;
    PERFORM ub.send_email_to_user(placed.user_id, 'Your order: ' || line.product_name,
        format('Thank you! %s × %s, %s.%s €. We will tell you when it ships.', line.quantity, line.product_name,
               line.total_cents / 100, lpad((line.total_cents % 100)::text, 2, '0')));
    RETURN line;
END;
$$;

COMMENT ON FUNCTION fn.place_order(uuid, integer) IS 'Orders a product; a confirmation email follows.';

-- Exposed at POST /api/rpc/my_orders
CREATE OR REPLACE FUNCTION fn.my_orders()
RETURNS SETOF public.order_lines
LANGUAGE sql
STABLE
AS $$
    SELECT l.* FROM public.order_lines l
    JOIN public.orders o ON o.id = l.id
    WHERE o.user_id = ub.user_id()
    ORDER BY l.created_at DESC
$$;

COMMENT ON FUNCTION fn.my_orders() IS 'My orders, newest first.';

-- Exposed at POST /api/rpc/all_orders — admins only.
CREATE OR REPLACE FUNCTION fn.all_orders()
RETURNS SETOF public.order_lines
LANGUAGE plpgsql
STABLE
AS $$
BEGIN
    PERFORM ub.has_role_or_throw('admin');
    RETURN QUERY SELECT * FROM public.order_lines l ORDER BY l.created_at DESC LIMIT 200;
END;
$$;

COMMENT ON FUNCTION fn.all_orders() IS 'Admins: the last 200 orders, newest first.';

-- Exposed at POST /api/rpc/set_order_status — admins only.
CREATE OR REPLACE FUNCTION fn.set_order_status(order_id uuid, status text)
RETURNS public.order_lines
LANGUAGE plpgsql
AS $$
DECLARE
    changed public.orders;
    line public.order_lines;
BEGIN
    PERFORM ub.has_role_or_throw('admin');
    UPDATE public.orders o SET status = set_order_status.status, updated_at = now()
    WHERE o.id = order_id
    RETURNING * INTO changed;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No order %', order_id USING ERRCODE = 'P0002';
    END IF;
    SELECT * INTO line FROM public.order_lines l WHERE l.id = changed.id;
    PERFORM ub.notify_user(changed.user_id, 'order_status',
        jsonb_build_object('order_id', changed.id, 'status', changed.status));
    PERFORM ub.send_email_to_user(changed.user_id, 'Your order is ' || changed.status,
        format('%s × %s: %s.', line.quantity, line.product_name, changed.status));
    RETURN line;
END;
$$;

COMMENT ON FUNCTION fn.set_order_status(uuid, text) IS
    'Admins: placed, shipped, delivered or cancelled; the buyer is told at once and by email.';
