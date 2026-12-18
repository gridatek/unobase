CREATE TABLE protected.products (
    id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    name          text        NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
    description   text        NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
    price_cents   integer     NOT NULL CHECK (price_cents > 0),
    image_file_id uuid        REFERENCES ub_storage.files (id) ON DELETE SET NULL,
    created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE protected.orders (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid        NOT NULL REFERENCES ub_auth.users (id) ON DELETE CASCADE,
    product_id uuid        NOT NULL REFERENCES protected.products (id),
    quantity   integer     NOT NULL CHECK (quantity BETWEEN 1 AND 99),
    status     text        NOT NULL DEFAULT 'placed' CHECK (status IN ('placed', 'shipped', 'delivered', 'cancelled')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX orders_user_id_idx ON protected.orders (user_id);
CREATE INDEX orders_product_id_idx ON protected.orders (product_id);

CREATE TYPE protected.product AS (
    id          uuid,
    name        text,
    description text,
    price_cents integer,
    image_path  text,
    created_at  timestamptz
);

CREATE TYPE protected.order_line AS (
    id           uuid,
    product_id   uuid,
    product_name text,
    quantity     integer,
    total_cents  integer,
    status       text,
    buyer_email  text,
    created_at   timestamptz,
    updated_at   timestamptz
);

ALTER TABLE protected.products ENABLE ROW LEVEL SECURITY;

CREATE POLICY products_read ON protected.products FOR SELECT USING (ub_auth.user_id() IS NOT NULL);
CREATE POLICY products_admin ON protected.products
    USING (ub_auth.has_role('admin'))
    WITH CHECK (ub_auth.has_role('admin'));

ALTER TABLE protected.orders ENABLE ROW LEVEL SECURITY;

CREATE POLICY own_orders ON protected.orders
    USING (user_id = ub_auth.user_id())
    WITH CHECK (user_id = ub_auth.user_id());
CREATE POLICY orders_admin ON protected.orders
    USING (ub_auth.has_role('admin'))
    WITH CHECK (ub_auth.has_role('admin'));
