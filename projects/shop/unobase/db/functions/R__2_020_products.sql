-- The first picture is the cover. Read the gallery in order, including full sizes for the detail view.
CREATE OR REPLACE VIEW public.catalog WITH (security_invoker = true) AS
    SELECT p.id, p.name, p.description, p.price_cents, ub.thumbnail_path(g.ids[1]) AS image_path, p.created_at,
           coalesce(g.ids, '{}') AS image_ids, coalesce(g.paths, '{}') AS image_paths
    FROM public.products p
    CROSS JOIN LATERAL (
        SELECT array_agg(i.file_id ORDER BY i.position) ids,
               array_agg(ub.public_path(i.file_id) ORDER BY i.position) paths
        FROM public.product_images i WHERE i.product_id = p.id
    ) g;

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

-- The last reference also owns cleanup. Older catalog entries could share one picture.
CREATE OR REPLACE FUNCTION public.remove_product_image()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
    DELETE FROM ub.files f WHERE f.id = OLD.file_id AND f.bucket = 'products' AND f.owner_id IS NULL
      AND NOT EXISTS (SELECT FROM public.product_images i WHERE i.file_id = f.id);
    RETURN NULL;
END;
$$;

CREATE OR REPLACE TRIGGER remove_product_image
    AFTER DELETE ON public.product_images FOR EACH ROW EXECUTE FUNCTION public.remove_product_image();

-- Serialize edits and refuse an outdated gallery instead of silently removing another admin's changes.
CREATE OR REPLACE FUNCTION fn.set_product_images(product_id uuid, image_ids uuid[], previous_ids uuid[])
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
    current_ids uuid[];
    picture uuid;
BEGIN
    PERFORM ub.has_role_or_throw('admin');
    PERFORM 1 FROM public.products p WHERE p.id = product_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Product not found'; END IF;
    SELECT ARRAY(SELECT i.file_id FROM public.product_images i
                 WHERE i.product_id = set_product_images.product_id ORDER BY i.position) INTO current_ids;
    IF previous_ids IS DISTINCT FROM current_ids THEN
        RAISE EXCEPTION 'The pictures changed. Reload the product and try again.';
    END IF;
    IF image_ids IS NULL OR cardinality(image_ids) > 8 OR
       cardinality(image_ids) <> (SELECT count(DISTINCT id) FROM unnest(image_ids) id) THEN
        RAISE EXCEPTION 'Choose up to eight different pictures';
    END IF;
    FOREACH picture IN ARRAY image_ids LOOP
        IF NOT picture = ANY(current_ids) AND NOT ub.claim_upload(picture, 'products', true) THEN
            RAISE EXCEPTION 'Choose a new picture you uploaded for this product';
        END IF;
    END LOOP;

    DELETE FROM public.product_images i
    WHERE i.product_id = set_product_images.product_id AND NOT i.file_id = ANY(image_ids);
    INSERT INTO public.product_images (product_id, file_id, position)
    SELECT set_product_images.product_id, id, n FROM unnest(image_ids) WITH ORDINALITY AS images(id, n)
    ON CONFLICT ON CONSTRAINT product_images_pkey DO UPDATE SET position = EXCLUDED.position;
    UPDATE public.products SET image_file_id = image_ids[1] WHERE id = set_product_images.product_id;
END;
$$;

CREATE OR REPLACE FUNCTION fn.create_product(
    product_name text,
    price_cents integer,
    description text DEFAULT '',
    image_file_id uuid DEFAULT NULL,
    image_ids uuid[] DEFAULT '{}'
)
RETURNS public.catalog
LANGUAGE plpgsql
AS $$
DECLARE
    product_id uuid;
    created public.catalog;
BEGIN
    PERFORM ub.has_role_or_throw('admin');
    INSERT INTO public.products (name, description, price_cents)
    VALUES (trim(product_name), coalesce(create_product.description, ''), create_product.price_cents)
    RETURNING id INTO product_id;
    PERFORM fn.set_product_images(product_id,
        CASE WHEN image_file_id IS NULL THEN image_ids ELSE array_prepend(image_file_id, image_ids) END, '{}');
    SELECT * INTO created FROM public.catalog c WHERE c.id = product_id;
    RETURN created;
END;
$$;

COMMENT ON FUNCTION fn.create_product(text, integer, text, uuid, uuid[]) IS
    'Admins can add a product with up to eight pictures. The first is the cover.';
