-- Who may subscribe to which realtime channel (docs/realtime.md, "Channels"). Run by the backend as the user (same
-- role and app.user_id as an RPC call), so RLS applies. The `user` channel is handled by the backend and always
-- allowed; anything this function doesn't accept is refused.
--
-- Demo: `project:<id>`, for the projects I can see (RLS: my own).
CREATE OR REPLACE FUNCTION realtime.authorize(channel text)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
    SELECT CASE
        WHEN channel ~ '^project:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN EXISTS (
            SELECT 1 FROM private.projects WHERE id = CAST(split_part(channel, ':', 2) AS uuid))
        ELSE false
    END
$$;
