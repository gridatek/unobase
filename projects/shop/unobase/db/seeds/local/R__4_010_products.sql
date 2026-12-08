-- Local only: a few products to order, without pictures (an admin adds some in the app).
INSERT INTO protected.products (id, name, description, price_cents) VALUES
    ('00000000-0000-4000-8000-000000000001', 'Coffee mug', 'Holds a lot of coffee.', 1200),
    ('00000000-0000-4000-8000-000000000002', 'Notebook', 'Dotted, 120 pages.', 900),
    ('00000000-0000-4000-8000-000000000003', 'Hoodie', 'Grey, with the company logo.', 4500)
ON CONFLICT (id) DO NOTHING;
