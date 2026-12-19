-- Who may subscribe to which realtime channel (docs/features/realtime.md, "Channels"). Run by the backend as the user, so RLS
-- applies. The `user` channel (the user's own events) is handled by the backend and always allowed; anything this
-- function doesn't accept is refused.
--   ticket:<id>  a ticket's events (a new message, closed) and its live channel (typing, who is there): the ticket's
--                customer and the agents, as for the ticket itself.
--   agents       the agents' events: a ticket opened or updated.
CREATE OR REPLACE FUNCTION protected.realtime_authorize(channel text)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
    SELECT CASE
        WHEN channel ~ '^ticket:[0-9a-f-]{36}$' THEN EXISTS (
            SELECT 1 FROM protected.tickets t
            WHERE t.id = CAST(split_part(channel, ':', 2) AS uuid)
              AND (t.user_id = ub_auth.user_id() OR ub_auth.has_role('agent')))
        WHEN channel = 'agents' THEN ub_auth.has_role('agent')
        ELSE false
    END
$$;
