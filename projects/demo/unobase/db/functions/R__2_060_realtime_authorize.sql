-- Who may subscribe to which realtime channel (docs/features/realtime.md, "Channels"). Run by the backend as the user (same
-- role and app.user_id as an RPC call). The `user` channel is handled by the backend and always
-- allowed; anything this function doesn't accept is refused.
--
-- Demo: `project:<id>`, for my own projects, and `room:lobby`, a chat room for every logged-in
-- user (live channel, docs/features/realtime.md).
CREATE OR REPLACE FUNCTION protected.realtime_authorize(channel text)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
    SELECT CASE
        WHEN channel = 'room:lobby' THEN ub_auth.user_id() IS NOT NULL
        WHEN channel ~ '^project:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN EXISTS (
            SELECT 1 FROM protected.projects
            WHERE id = CAST(split_part(channel, ':', 2) AS uuid) AND owner_id = ub_auth.user_id())
        ELSE false
    END
$$;
