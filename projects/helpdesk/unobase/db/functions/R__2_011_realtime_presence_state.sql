-- What a member of a live channel shows the others (docs/features/realtime.md, "Presence"). Run by the backend as the
-- user at each track: the page sends { "agent": … }, but whether the user is an agent is their role, not what the page
-- says, so it is replaced here. Any other state is kept as sent.
CREATE OR REPLACE FUNCTION protected.realtime_presence_state(channel text, state jsonb)
RETURNS jsonb
LANGUAGE sql
STABLE
AS $$
    SELECT state || jsonb_build_object('agent', ub_auth.has_role('agent'))
$$;
