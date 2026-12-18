-- The catalog. Pictures are public files (docs/features/storage.md): the frontend uploads one, then saves its id here, and
-- shows it with client.storage.publicUrl(image_path).

-- What list_products and create_product answer. Its fields are never null but the picture (docs/database/openapi.md, "Hints").
COMMENT ON TYPE protected.product_view IS
    E'A product, with its picture''s path.\n@not-null id, name, description, price_cents, created_at';

-- Exposed at POST /rpc/list_products
CREATE OR REPLACE FUNCTION public.list_products()
RETURNS SETOF protected.product_view
LANGUAGE sql
STABLE
AS $$
    SELECT p.id, p.name, p.description, p.price_cents, ub_storage.public_path(p.image_file_id), p.created_at
    FROM protected.products p
    ORDER BY p.created_at DESC, p.name
$$;

COMMENT ON FUNCTION public.list_products() IS 'The products, newest first.';

-- Exposed at POST /rpc/create_product — admins only.
CREATE OR REPLACE FUNCTION public.create_product(
    product_name text,
    price_cents integer,
    description text DEFAULT '',
    image_file_id uuid DEFAULT NULL
)
RETURNS protected.product_view
LANGUAGE plpgsql
AS $$
DECLARE
    created protected.products;
BEGIN
    IF NOT ub_auth.has_role('admin') THEN
        RAISE EXCEPTION 'Only the shop''s admins can add products' USING ERRCODE = '42501';
    END IF;
    IF image_file_id IS NOT NULL AND NOT ub_storage.is_my_public_file(image_file_id) THEN
        RAISE EXCEPTION 'The picture must be a public file you uploaded';
    END IF;
    INSERT INTO protected.products (name, description, price_cents, image_file_id)
    VALUES (trim(product_name), coalesce(create_product.description, ''), create_product.price_cents,
            create_product.image_file_id)
    RETURNING * INTO created;
    RETURN ROW(created.id, created.name, created.description, created.price_cents,
               ub_storage.public_path(created.image_file_id), created.created_at);
END;
$$;

COMMENT ON FUNCTION public.create_product(text, integer, text, uuid) IS
    'Admins: adds a product, with a picture (a public file uploaded by the caller) or none.';
