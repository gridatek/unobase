CREATE TABLE public.product_images (
    product_id uuid NOT NULL REFERENCES public.products (id) ON DELETE CASCADE,
    file_id uuid NOT NULL REFERENCES ub.files (id),
    position integer NOT NULL CHECK (position BETWEEN 1 AND 8),
    PRIMARY KEY (product_id, file_id),
    UNIQUE (product_id, position) DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX product_images_file_idx ON public.product_images (file_id);
ALTER TABLE public.product_images ENABLE ROW LEVEL SECURITY;
CREATE POLICY images_read ON public.product_images FOR SELECT USING (ub.is_authenticated());
CREATE POLICY images_admin ON public.product_images USING (ub.has_role('admin')) WITH CHECK (ub.has_role('admin'));

INSERT INTO public.product_images (product_id, file_id, position)
SELECT id, image_file_id, 1 FROM public.products WHERE image_file_id IS NOT NULL;

UPDATE ub.files SET owner_id = NULL, bucket = 'products'
WHERE id IN (SELECT file_id FROM public.product_images);

DROP FUNCTION IF EXISTS fn.create_product(text, integer, text, uuid);
DROP FUNCTION IF EXISTS fn.list_products();
DROP VIEW IF EXISTS public.catalog;
ALTER TABLE public.products DROP COLUMN image_file_id;
