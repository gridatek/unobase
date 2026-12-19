-- Exposed at POST /rpc/hello — callable without logging in (@public).
-- Replaced by code in the demo backend (backend/openapi.yaml, docs/contributing/architecture.md "Where the logic lives"): kept to
-- show that a project route wins over the SQL function. A real project would drop it once the code is live.
CREATE OR REPLACE FUNCTION public.hello(name text DEFAULT 'world')
RETURNS text
LANGUAGE sql
STABLE
AS $$
    SELECT 'Hello, ' || name || '!'
$$;

COMMENT ON FUNCTION public.hello(text) IS E'Says hello. Callable without logging in.\n@public';
