-- Orders: placing one sends a confirmation email (a background job, docs/features/email.md); an admin changing its status
-- tells the buyer at once (an event on their own channel, docs/features/realtime.md) and by email.

-- What the order functions answer. Never null but the buyer's address (docs/database/openapi.md, "Hints").
COMMENT ON TYPE public.order_line IS
    E'An order, with its product.\n@not-null id, product_id, product_name, quantity, total_cents, status, created_at, updated_at';

-- The buyer's address, for the buyer or an admin: ub.user_email (request roles cannot read ub.users).
CREATE OR REPLACE FUNCTION public.order_line(o public.orders)
RETURNS public.order_line
LANGUAGE sql
STABLE
AS $$
    SELECT ROW(o.id, o.product_id, p.name, o.quantity, o.quantity * p.price_cents, o.status,
               ub.user_email(o.user_id, 'admin'), o.created_at, o.updated_at)::public.order_line
    FROM public.products p
    WHERE p.id = o.product_id
$$;

-- Exposed at POST /rpc/place_order
CREATE OR REPLACE FUNCTION fn.place_order(product_id uuid, quantity integer DEFAULT 1)
RETURNS public.order_line
LANGUAGE plpgsql
AS $$
DECLARE
    placed public.orders;
    line public.order_line;
BEGIN
    INSERT INTO public.orders (user_id, product_id, quantity)
    VALUES (ub.user_id(), place_order.product_id, place_order.quantity)
    RETURNING * INTO placed;
    line := public.order_line(placed);
    PERFORM ub.send_email_to_user(placed.user_id, 'Your order: ' || line.product_name,
        format('Thank you! %s × %s, %s.%s €. We will tell you when it ships.', line.quantity, line.product_name,
               line.total_cents / 100, lpad((line.total_cents % 100)::text, 2, '0')));
    RETURN line;
END;
$$;

COMMENT ON FUNCTION fn.place_order(uuid, integer) IS 'Orders a product; a confirmation email follows.';

-- Exposed at POST /rpc/my_orders
CREATE OR REPLACE FUNCTION fn.my_orders()
RETURNS SETOF public.order_line
LANGUAGE sql
STABLE
AS $$
    SELECT l.* FROM public.orders o, LATERAL public.order_line(o) l
    WHERE o.user_id = ub.user_id()
    ORDER BY o.created_at DESC
$$;

COMMENT ON FUNCTION fn.my_orders() IS 'My orders, newest first.';

-- Exposed at POST /rpc/all_orders — admins only.
CREATE OR REPLACE FUNCTION fn.all_orders()
RETURNS SETOF public.order_line
LANGUAGE plpgsql
STABLE
AS $$
BEGIN
    IF NOT ub.has_role('admin') THEN
        RAISE EXCEPTION 'Only the shop''s admins can see every order' USING ERRCODE = '42501';
    END IF;
    RETURN QUERY SELECT l.* FROM public.orders o, LATERAL public.order_line(o) l ORDER BY o.created_at DESC LIMIT 200;
END;
$$;

COMMENT ON FUNCTION fn.all_orders() IS 'Admins: the last 200 orders, newest first.';

-- Exposed at POST /rpc/set_order_status — admins only.
CREATE OR REPLACE FUNCTION fn.set_order_status(order_id uuid, status text)
RETURNS public.order_line
LANGUAGE plpgsql
AS $$
DECLARE
    changed public.orders;
    line public.order_line;
BEGIN
    IF NOT ub.has_role('admin') THEN
        RAISE EXCEPTION 'Only the shop''s admins can change an order' USING ERRCODE = '42501';
    END IF;
    UPDATE public.orders o SET status = set_order_status.status, updated_at = now()
    WHERE o.id = order_id
    RETURNING * INTO changed;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No order %', order_id USING ERRCODE = 'P0002';
    END IF;
    line := public.order_line(changed);
    PERFORM ub.notify_user(changed.user_id, 'order_status',
        jsonb_build_object('order_id', changed.id, 'status', changed.status));
    PERFORM ub.send_email_to_user(changed.user_id, 'Your order is ' || changed.status,
        format('%s × %s: %s.', line.quantity, line.product_name, changed.status));
    RETURN line;
END;
$$;

COMMENT ON FUNCTION fn.set_order_status(uuid, text) IS
    'Admins: placed, shipped, delivered or cancelled; the buyer is told at once and by email.';
