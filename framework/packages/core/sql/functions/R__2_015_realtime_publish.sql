-- Sending to a realtime channel from SQL (docs/features/realtime.md), from triggers or functions: after the transaction
-- commits, never if it rolls back. The payload goes to everyone in the channel: keep it small (an id is usually enough;
-- the client re-reads through its own rpc call).
--
-- Saved, for what nobody may miss: who was away gets it when they come back.
--   PERFORM ub.publish('project:' || NEW.id, 'project_renamed', jsonb_build_object('name', NEW.name));
--   PERFORM ub.notify_user(NEW.owner_id, 'project_created', jsonb_build_object('id', NEW.id));
-- The changes of a table, without a trigger to write: ub.publish_changes (R__2_020_realtime_changes.sql).
-- Not saved, for who is there now:
--   PERFORM ub.broadcast('room:' || NEW.room_id, 'moved', jsonb_build_object('x', NEW.x));

CREATE OR REPLACE FUNCTION ub.is_channel(channel text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
    SELECT length(channel) <= 200 AND channel ~ '^[A-Za-z0-9_-]+(:[A-Za-z0-9_.-]+)*$'
$$;

-- Refuses a wrong channel, event name or payload.
CREATE OR REPLACE FUNCTION ub.check_message(channel text, event text, payload jsonb)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog
AS $$
BEGIN
    IF ub.is_channel(channel) IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid realtime channel: %', channel USING ERRCODE = '22023';
    END IF;
    IF event IS NULL OR event !~ '^[A-Za-z][A-Za-z0-9_.-]{0,99}$' THEN
        RAISE EXCEPTION 'Invalid realtime event name: %', event USING ERRCODE = '22023';
    END IF;
    IF payload IS NULL OR octet_length(CAST(payload AS text)) > 4096 THEN
        RAISE EXCEPTION 'Realtime payloads must be JSON of at most 4096 bytes' USING ERRCODE = '22023';
    END IF;
END
$$;

-- SECURITY DEFINER: requests can publish through it, but can't read or write ub.events themselves.

CREATE OR REPLACE FUNCTION ub.publish(channel text, event text, payload jsonb DEFAULT '{}')
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
    PERFORM ub.check_message(channel, event, payload);
    INSERT INTO ub.events (channel, event, payload) VALUES (channel, event, payload);
    -- Wakes the backends, which then read the new rows. Sent at commit; identical notifications of one
    -- transaction are merged into one.
    PERFORM pg_notify('unobase_realtime', '');
END
$$;

-- The user's own channel: `user` for the client, stored as `user:<id>`. Does nothing when user_id is NULL, so a
-- trigger never fails a change because of it.
CREATE OR REPLACE FUNCTION ub.notify_user(user_id uuid, event text, payload jsonb DEFAULT '{}')
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
    IF user_id IS NOT NULL THEN
        PERFORM ub.publish('user:' || user_id, event, payload);
    END IF;
END
$$;

-- To everyone in the channel now, on every backend instance.
CREATE OR REPLACE FUNCTION ub.broadcast(channel text, event text, payload jsonb DEFAULT '{}')
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
    PERFORM ub.check_message(channel, event, payload);
    -- n: PostgreSQL merges identical notifications of one transaction, and these are two messages.
    PERFORM pg_notify('unobase_realtime_live', CAST(
        jsonb_build_object('c', channel, 'e', event, 'p', payload, 'f', NULL, 'n', random()) AS text));
END
$$;

-- Asks the project's rule again now, not within 30 seconds, for everyone in the channel or for one user: whoever it refuses
-- is out. With the change that removes them:
--   DELETE FROM public.players WHERE …;
--   PERFORM ub.recheck_channel('room:' || room_id, player_id);
CREATE OR REPLACE FUNCTION ub.recheck_channel(channel text, user_id uuid DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
    PERFORM ub.check_message(channel, 'recheck', '{}');
    PERFORM pg_notify('unobase_realtime_recheck', CAST(jsonb_build_object('channel', channel, 'user', user_id) AS text));
END
$$;
