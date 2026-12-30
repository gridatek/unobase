-- Push notifications (docs/features/push.md): each one is a background job of kind send_push for each of the user's devices,
-- enqueued in the same transaction as the change (nothing is sent if it rolls back), sent by the backend.
--   PERFORM ub.send_push(project.owner_id, 'Your project is ready', url => '/projects/' || project.id);

-- The user's devices whose session is still there. In external mode, the login server's logouts delete theirs (below).
CREATE OR REPLACE VIEW ub.push_devices AS
    SELECT d.id, d.user_id, d.endpoint, d.p256dh, d.auth
    FROM ub.push_subscriptions d
    WHERE d.session_id IS NULL OR EXISTS (SELECT 1 FROM ub.sessions s WHERE s.id = d.session_id AND s.expires_at > now());

-- Returns how many devices it goes to: 0, and nobody will see it. SECURITY DEFINER: requests can't read the devices. The
-- jobs still run as the caller.
CREATE OR REPLACE FUNCTION ub.send_push(user_id uuid, title text, body text DEFAULT NULL, url text DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
    notification jsonb := jsonb_strip_nulls(jsonb_build_object('title', title, 'body', body, 'url', url));
    device uuid;
    devices integer := 0;
BEGIN
    IF title IS NULL OR btrim(title) = '' THEN
        RAISE EXCEPTION 'A push notification needs a title' USING ERRCODE = '22023';
    END IF;
    -- The push services take 4096 bytes, encryption included.
    IF octet_length(CAST(notification AS text)) > 3000 THEN
        RAISE EXCEPTION 'This push notification is too long: at most 3000 bytes with its title, body and url' USING ERRCODE = '22023';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM ub.users u WHERE u.id = send_push.user_id) THEN
        RAISE EXCEPTION 'No such user: %', user_id USING ERRCODE = '22023';
    END IF;
    FOR device IN SELECT d.id FROM ub.push_devices d WHERE d.user_id = send_push.user_id LOOP
        PERFORM ub.enqueue_job('send_push', jsonb_build_object('device', device, 'notification', notification));
        devices := devices + 1;
    END LOOP;
    RETURN devices;
END
$$;

COMMENT ON FUNCTION ub.send_push(uuid, text, text, text) IS
    'Sends a notification to each of a user''s devices, after the transaction commits: send_push jobs. How many devices.';

-- External mode: the login server ended a session (sid), or all of a user's (subject). Their devices go with it.
CREATE OR REPLACE FUNCTION ub.forget_push_devices()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
    IF NEW.sid IS NOT NULL THEN
        DELETE FROM ub.push_subscriptions WHERE external_sid = NEW.sid;
    ELSE
        DELETE FROM ub.push_subscriptions d USING ub.accounts a
        WHERE a.provider_id = 'external' AND a.account_id = NEW.subject AND d.user_id = a.user_id;
    END IF;
    RETURN NULL;
END
$$;

CREATE OR REPLACE TRIGGER forget_push_devices
    AFTER INSERT ON ub.ended_sessions
    FOR EACH ROW EXECUTE FUNCTION ub.forget_push_devices();

COMMENT ON TABLE ub.push_subscriptions
    IS 'The users'' devices that asked for notifications, each with its session. See docs/features/push.md.';
COMMENT ON COLUMN ub.push_subscriptions.external_sid IS 'External mode: the login server''s session (sid).';
COMMENT ON COLUMN ub.push_subscriptions.endpoint IS 'The browser''s push service, and this device there.';
