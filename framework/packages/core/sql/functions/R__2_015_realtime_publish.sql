-- Publishing realtime events from SQL (docs/features/realtime.md). Call them from triggers or functions: the event is stored
-- in the same transaction as the change, and sent to subscribers after it commits (never if it rolls back).
--
--   PERFORM ub_realtime.publish('project:' || NEW.id, 'project_renamed', jsonb_build_object('name', NEW.name));
--   PERFORM ub_realtime.notify_user(NEW.owner_id, 'project_created', jsonb_build_object('id', NEW.id));
--
-- SECURITY DEFINER: request roles (anon, authenticated) can publish through these functions, but can't read or
-- write ub_realtime.events themselves. The payload goes to every subscriber of the channel: keep it small (an id is
-- usually enough; the client re-reads through its own rpc call, where RLS applies).

CREATE OR REPLACE FUNCTION ub_realtime.publish(channel text, event text, payload jsonb DEFAULT '{}')
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
    IF channel IS NULL OR length(channel) > 200 OR channel !~ '^[A-Za-z0-9_-]+(:[A-Za-z0-9_.-]+)*$' THEN
        RAISE EXCEPTION 'Invalid realtime channel: %', channel USING ERRCODE = '22023';
    END IF;
    IF event IS NULL OR event !~ '^[A-Za-z][A-Za-z0-9_.-]{0,99}$' THEN
        RAISE EXCEPTION 'Invalid realtime event name: %', event USING ERRCODE = '22023';
    END IF;
    IF payload IS NULL OR octet_length(CAST(payload AS text)) > 4096 THEN
        RAISE EXCEPTION 'Realtime payloads must be JSON of at most 4096 bytes' USING ERRCODE = '22023';
    END IF;

    INSERT INTO ub_realtime.events (channel, event, payload) VALUES (channel, event, payload);
    -- Wakes the backends, which then read the new rows. Sent at commit; identical notifications of one
    -- transaction are merged into one.
    PERFORM pg_notify('unobase_realtime', '');
END
$$;

-- The user's own channel: `user` for the client, stored as `user:<id>`. Does nothing when user_id is NULL, so a
-- trigger never fails a change because of it.
CREATE OR REPLACE FUNCTION ub_realtime.notify_user(user_id uuid, event text, payload jsonb DEFAULT '{}')
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
    IF user_id IS NOT NULL THEN
        PERFORM ub_realtime.publish('user:' || user_id, event, payload);
    END IF;
END
$$;
