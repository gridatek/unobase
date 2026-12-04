-- Exposed at POST /rpc/hello — callable without logging in.
CREATE OR REPLACE FUNCTION public.hello(name text DEFAULT 'world')
RETURNS text
LANGUAGE sql
STABLE
AS $$
    SELECT 'Hello, ' || name || '!'
$$;
