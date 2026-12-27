INSERT INTO public.posts (slug, title, body, published_at) VALUES
    ('hello', 'Hello', 'The first post of this blog.', '2026-12-01 09:00Z'),
    ('one-server', 'One server for everything', E'The pages and the API are the same Node.js app.\n\nThe server sends the whole page, so it can be read before any JavaScript runs. Then the browser takes over.', '2026-12-20 09:00Z')
ON CONFLICT (slug) DO UPDATE SET title = EXCLUDED.title, body = EXCLUDED.body, published_at = EXCLUDED.published_at;
