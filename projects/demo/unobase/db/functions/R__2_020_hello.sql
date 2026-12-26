-- Exposed at POST /api/rpc/hello — callable without logging in (@public).
CREATE OR REPLACE FUNCTION fn.hello(name text DEFAULT 'world')
RETURNS text
LANGUAGE sql
STABLE
AS $$
    SELECT 'Hello, ' || name || '!'
$$;

COMMENT ON FUNCTION fn.hello(text) IS E'Says hello. Callable without logging in.\n@public';
