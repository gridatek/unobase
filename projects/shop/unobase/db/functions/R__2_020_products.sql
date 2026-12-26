-- The catalog. Pictures are public files (docs/features/storage.md): the frontend uploads one, then saves its id here, and
-- shows it with client.storage.publicUrl(image_path).

-- What the functions answer: a view, whose columns give the frontend its types (docs/database/types.md). With the caller's
-- rights (security_invoker): the tables' policies apply to them.
CREATE OR REPLACE VIEW public.catalog WITH (security_invoker = true) AS
    SELECT p.id, p.name, p.description, p.price_cents, ub.public_path(p.image_file_id) AS image_path, p.created_at
    FROM public.products p;

COMMENT ON VIEW public.catalog IS 'The products, with their picture''s path.';

-- Exposed at POST /api/rpc/list_products
CREATE OR REPLACE FUNCTION fn.list_products()
RETURNS SETOF public.catalog
LANGUAGE sql
STABLE
AS $$
    SELECT * FROM public.catalog ORDER BY created_at DESC, name
$$;

COMMENT ON FUNCTION fn.list_products() IS 'The products, newest first.';

-- Exposed at POST /api/rpc/create_product — admins only.
CREATE OR REPLACE FUNCTION fn.create_product(
    product_name text,
    price_cents integer,
    description text DEFAULT '',
    image_file_id uuid DEFAULT NULL
)
RETURNS public.catalog
LANGUAGE plpgsql
AS $$
DECLARE
    product_id uuid;
    created public.catalog;
BEGIN
    PERFORM ub.has_role_or_throw('admin');
    IF image_file_id IS NOT NULL AND NOT ub.is_my_public_file(image_file_id) THEN
        RAISE EXCEPTION 'The picture must be a public file you uploaded';
    END IF;
    INSERT INTO public.products (name, description, price_cents, image_file_id)
    VALUES (trim(product_name), coalesce(create_product.description, ''), create_product.price_cents,
            create_product.image_file_id)
    RETURNING id INTO product_id;
    SELECT * INTO created FROM public.catalog c WHERE c.id = product_id;
    RETURN created;
END;
$$;

COMMENT ON FUNCTION fn.create_product(text, integer, text, uuid) IS
    'Admins: adds a product, with a picture (a public file uploaded by the caller) or none.';
