-- Background jobs (docs/features/jobs.md): enqueue from SQL; claim, finish and retry, called by the backends.
--
--   PERFORM ub_jobs.enqueue('send_welcome_email', jsonb_build_object('user_id', NEW.id));
--   PERFORM ub_jobs.enqueue('rebuild_report', jsonb_build_object('id', p_id), run_at => now() + interval '10 minutes',
--                        unique_key => 'report:' || p_id);
--
-- ub_jobs.enqueue is SECURITY DEFINER: request roles (anon, authenticated) can enqueue, but can't read or change
-- ub_jobs.jobs. The other functions run with the caller's rights: only the application account (the backends) and the
-- owner can use them.

-- Enqueues a job, run after the transaction commits (never if it rolls back), as whoever enqueued it: the logged-in
-- user, anon, or the application account (system). Returns the job's id; with a unique_key, while a job with that key
-- is pending or running, returns that job's id and enqueues nothing.
CREATE OR REPLACE FUNCTION ub_jobs.enqueue(
    kind         text,
    payload      jsonb       DEFAULT '{}',
    run_at       timestamptz DEFAULT now(),
    unique_key   text        DEFAULT NULL,
    max_attempts integer     DEFAULT 5
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
    -- The caller's role, unchanged by SECURITY DEFINER: authenticated or anon in a request, none for the application
    -- account and migrations.
    caller_role text := current_setting('role');
    job_run_as  text;
    job_user    uuid;
    job_id      bigint;
BEGIN
    IF kind IS NULL OR kind !~ '^[a-z][a-z0-9_]{0,62}$' THEN
        RAISE EXCEPTION 'Invalid job kind: % (lowercase letters, digits and _, starting with a letter)', kind
            USING ERRCODE = '22023';
    END IF;
    IF payload IS NULL OR octet_length(CAST(payload AS text)) > 65536 THEN
        RAISE EXCEPTION 'Job payloads must be JSON of at most 64 KB' USING ERRCODE = '22023';
    END IF;
    IF max_attempts IS NULL OR max_attempts NOT BETWEEN 1 AND 100 THEN
        RAISE EXCEPTION 'max_attempts must be from 1 to 100, got %', max_attempts USING ERRCODE = '22023';
    END IF;

    IF caller_role = 'authenticated' THEN
        job_run_as := 'user';
        job_user := ub_auth.user_id();
        IF job_user IS NULL THEN
            RAISE EXCEPTION 'ub_jobs.enqueue: role authenticated without app.user_id' USING ERRCODE = '42501';
        END IF;
    ELSIF caller_role = 'anon' THEN
        job_run_as := 'anon';
    ELSIF caller_role = 'none' THEN
        job_run_as := 'system';
    ELSE
        RAISE EXCEPTION 'ub_jobs.enqueue: unknown role %', caller_role USING ERRCODE = '42501';
    END IF;

    FOR attempt IN 1..3 LOOP
        INSERT INTO ub_jobs.jobs (kind, payload, run_as, user_id, run_at, unique_key, max_attempts)
        VALUES (enqueue.kind, enqueue.payload, job_run_as, job_user, coalesce(enqueue.run_at, now()),
                enqueue.unique_key, enqueue.max_attempts)
        ON CONFLICT DO NOTHING
        RETURNING id INTO job_id;
        IF job_id IS NOT NULL THEN
            -- Wakes the backends at commit (identical notifications of one transaction are merged).
            PERFORM pg_notify('unobase_jobs', '');
            RETURN job_id;
        END IF;
        SELECT j.id INTO job_id FROM ub_jobs.jobs j
        WHERE j.unique_key = enqueue.unique_key AND j.status IN ('pending', 'running');
        IF job_id IS NOT NULL THEN
            RETURN job_id;
        END IF;
        -- That job just finished: try again.
    END LOOP;
    RAISE EXCEPTION 'ub_jobs.enqueue: could not enqueue % (unique key %)', kind, unique_key;
END
$$;

-- Called by the backends: takes up to how_many due jobs of the kinds this instance can run (its code handlers, plus
-- any kind with a SQL handler protected.job_<kind>(jsonb)), and leases them. Jobs whose lease ended (their instance
-- stopped) are taken again, or failed when no attempt is left. Instances never take the same job (SKIP LOCKED).
CREATE OR REPLACE FUNCTION ub_jobs.claim(kinds text[], how_many integer, lease_seconds integer DEFAULT 300)
RETURNS SETOF ub_jobs.jobs
LANGUAGE sql
SET search_path = pg_catalog
AS $$
    UPDATE ub_jobs.jobs
    SET status = 'failed', finished_at = now(), locked_until = NULL,
        last_error = 'Not finished before its lease ended (its instance stopped, or it ran too long)'
    WHERE status = 'running' AND locked_until < now() AND attempts >= max_attempts;

    UPDATE ub_jobs.jobs j
    SET status = 'running', attempts = j.attempts + 1, locked_until = now() + make_interval(secs => lease_seconds)
    FROM (
        SELECT c.id FROM ub_jobs.jobs c
        WHERE ((c.status = 'pending' AND c.run_at <= now()) OR (c.status = 'running' AND c.locked_until < now()))
          AND (c.kind = ANY (kinds) OR to_regprocedure('protected.job_' || c.kind || '(jsonb)') IS NOT NULL)
        ORDER BY c.run_at, c.id
        LIMIT how_many
        FOR UPDATE OF c SKIP LOCKED
    ) due
    WHERE j.id = due.id
    RETURNING j.*;
$$;

-- Called by the backends: the attempt succeeded. False if the job isn't this attempt's anymore (its lease ended and
-- another instance took it): a SQL handler's transaction is then rolled back.
CREATE OR REPLACE FUNCTION ub_jobs.finish(job_id bigint, attempt integer)
RETURNS boolean
LANGUAGE sql
SET search_path = pg_catalog
AS $$
    WITH done AS (
        UPDATE ub_jobs.jobs SET status = 'done', finished_at = now(), locked_until = NULL
        WHERE id = job_id AND attempts = attempt AND status = 'running'
        RETURNING 1
    )
    SELECT count(*) > 0 FROM done
$$;

-- Called by the backends: the attempt failed. Retried after 5 s, 10 s, 20 s... (at most 1 hour), or failed for good
-- after max_attempts. Returns the new status (pending or failed), or null if the job isn't this attempt's anymore.
CREATE OR REPLACE FUNCTION ub_jobs.fail(job_id bigint, attempt integer, error text)
RETURNS text
LANGUAGE sql
SET search_path = pg_catalog
AS $$
    UPDATE ub_jobs.jobs
    SET status = CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'pending' END,
        run_at = CASE WHEN attempts >= max_attempts THEN run_at
                      ELSE now() + make_interval(secs => least(5 * power(2, attempts - 1), 3600)) END,
        finished_at = CASE WHEN attempts >= max_attempts THEN now() END,
        locked_until = NULL,
        last_error = left(coalesce(error, 'Unknown error'), 2000)
    WHERE id = job_id AND attempts = attempt AND status = 'running'
    RETURNING status
$$;

-- Called by the backends every hour: deletes done and failed jobs finished more than retention_days ago.
CREATE OR REPLACE FUNCTION ub_jobs.cleanup(retention_days integer)
RETURNS integer
LANGUAGE sql
SET search_path = pg_catalog
AS $$
    WITH deleted AS (
        DELETE FROM ub_jobs.jobs
        WHERE status IN ('done', 'failed') AND finished_at < now() - make_interval(days => retention_days)
        RETURNING 1
    )
    SELECT CAST(count(*) AS integer) FROM deleted
$$;
