-- Products: every logged-in user sees them; the shop's admins change them (the role comes from the login server, in
-- the token: ub_auth.has_role reads it).
ALTER TABLE private.products ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS products_read ON private.products;
DROP POLICY IF EXISTS products_admin ON private.products;

CREATE POLICY products_read ON private.products FOR SELECT USING (ub_auth.user_id() IS NOT NULL);
CREATE POLICY products_admin ON private.products
    USING (ub_auth.has_role('admin'))
    WITH CHECK (ub_auth.has_role('admin'));

-- Orders: each user sees and places their own; admins see and update all.
ALTER TABLE private.orders ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS own_orders ON private.orders;
DROP POLICY IF EXISTS orders_admin ON private.orders;

CREATE POLICY own_orders ON private.orders
    USING (user_id = ub_auth.user_id())
    WITH CHECK (user_id = ub_auth.user_id());
CREATE POLICY orders_admin ON private.orders
    USING (ub_auth.has_role('admin'))
    WITH CHECK (ub_auth.has_role('admin'));
