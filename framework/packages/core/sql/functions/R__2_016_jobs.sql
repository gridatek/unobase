-- Background jobs (docs/features/jobs.md): enqueue from SQL; claim, finish and retry, called by the backends.
--
--   PERFORM ub.enqueue_job('send_welcome_email', jsonb_build_object('user_id', NEW.id));
--   PERFORM ub.enqueue_job('rebuild_report', jsonb_build_object('id', p_id), run_at => now() + interval '10 minutes',
--                        unique_key => 'report:' || p_id);
--
-- ub.enqueue_job is SECURITY DEFINER: requests can enqueue, but can't read or change ub.jobs. The other functions run
-- with the caller's rights: only the application account (the backends) and the owner can use them.

-- What a job and a schedule must have. The kind is short enough for its SQL handler, ub.job_<kind>: PostgreSQL cuts a name at
-- 63 characters, and would find another kind's.
CREATE OR REPLACE FUNCTION ub.check_job(kind text, payload jsonb)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog
AS $$
BEGIN
    IF (kind ~ '^[a-z][a-z0-9_]{0,58}$') IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid job kind: % (at most 59 lowercase letters, digits and _, starting with a letter)', kind
            USING ERRCODE = '22023';
    END IF;
    IF payload IS NULL OR octet_length(CAST(payload AS text)) > 65536 THEN
        RAISE EXCEPTION 'Job payloads must be JSON of at most 64 KB' USING ERRCODE = '22023';
    END IF;
END
$$;

-- Enqueues a job, run after the transaction commits (never if it rolls back), as whoever enqueued it: the logged-in
-- user, an anonymous visitor, or the application account (system). Returns the job's id; with a unique_key, while a job
-- with that key is pending, returns that job's id and enqueues nothing. One already running may have read its data
-- before the caller's change: another is enqueued, and starts after it. urgent: someone waits for it, so it goes before
-- the jobs that aren't.
CREATE OR REPLACE FUNCTION ub.enqueue_job(
    kind         text,
    payload      jsonb       DEFAULT '{}',
    run_at       timestamptz DEFAULT now(),
    unique_key   text        DEFAULT NULL,
    max_attempts integer     DEFAULT 5,
    urgent       boolean     DEFAULT false
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
#variable_conflict use_column
DECLARE
    -- The caller's role, unchanged by SECURITY DEFINER: ub_caller in a request, none for the application account and
    -- migrations.
    caller_role text := current_setting('role');
    job_run_as  text;
    job_user    uuid;
    job_id      bigint;
BEGIN
    PERFORM ub.check_job(kind, payload);
    IF max_attempts IS NULL OR max_attempts NOT BETWEEN 1 AND 100 THEN
        RAISE EXCEPTION 'max_attempts must be from 1 to 100, got %', max_attempts USING ERRCODE = '22023';
    END IF;

    IF caller_role = 'ub_caller' THEN
        job_user := ub.user_id();
        job_run_as := CASE WHEN job_user IS NULL THEN 'anonymous' ELSE 'user' END;
    ELSIF caller_role = 'none' THEN
        job_run_as := 'system';
    ELSE
        RAISE EXCEPTION 'ub.enqueue_job: unknown role %', caller_role USING ERRCODE = '42501';
    END IF;

    -- The update locks the waiting job until the caller's transaction ends: started before, it wouldn't see the change it
    -- is enqueued for.
    INSERT INTO ub.jobs AS waiting (kind, payload, run_as, user_id, run_at, unique_key, max_attempts, urgent)
    VALUES (enqueue_job.kind, enqueue_job.payload, job_run_as, job_user, coalesce(enqueue_job.run_at, now()),
            enqueue_job.unique_key, enqueue_job.max_attempts, enqueue_job.urgent)
    ON CONFLICT (unique_key, status) WHERE status IN ('pending', 'running')
        DO UPDATE SET urgent = waiting.urgent OR EXCLUDED.urgent
    RETURNING id INTO job_id;
    -- Wakes the backends at commit (identical notifications of one transaction are merged).
    PERFORM pg_notify('unobase_jobs', '');
    RETURN job_id;
END
$$;

-- Called by the backends: takes up to how_many due jobs of the kinds this instance can run (its code handlers, plus
-- any kind with a SQL handler ub.job_<kind>(jsonb)), and leases them. Jobs whose lease ended (their instance
-- stopped) are taken again, or failed when no attempt is left. Instances never take the same job (SKIP LOCKED), and a
-- job waits while another with its unique key runs.
--
-- The urgent ones go first. Then the kinds take turns, so that ten thousand of one don't hold up the others: the kind with
-- the fewest running, then the one this instance took the longest ago (recent: those it took, the last one at the end).
-- Of a kind, the oldest. Each step reads a few entries of jobs_due_idx, however many jobs wait.
CREATE OR REPLACE FUNCTION ub.claim_jobs(
    kinds text[], how_many integer, lease_seconds integer DEFAULT 300, recent text[] DEFAULT '{}')
RETURNS SETOF ub.jobs
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
    job_id bigint;
    turn   record;
BEGIN
    UPDATE ub.jobs
    SET status = 'failed', finished_at = now(), locked_until = NULL,
        last_error = 'Not finished before its lease ended (its instance stopped)'
    WHERE id IN (
        SELECT id FROM ub.jobs WHERE status = 'running' AND locked_until < now() AND attempts >= max_attempts
        FOR UPDATE SKIP LOCKED);

    FOR place IN 1 .. how_many LOOP
        -- With no attempt left, it was locked above: failed the next time.
        SELECT c.id INTO job_id FROM ub.jobs c
        WHERE c.status = 'running' AND c.locked_until < now() AND c.attempts < c.max_attempts
          AND (c.kind = ANY (kinds) OR to_regprocedure('ub.job_' || c.kind || '(jsonb)') IS NOT NULL)
        ORDER BY c.urgent DESC, c.run_at, c.id
        LIMIT 1
        FOR UPDATE SKIP LOCKED;

        IF job_id IS NULL THEN
            FOR turn IN
                -- The oldest of each kind, from one kind to the next in the index.
                WITH RECURSIVE oldest AS (
                    (SELECT j.urgent, j.kind, j.run_at, j.id FROM ub.jobs j
                     WHERE j.status = 'pending'
                     ORDER BY j.urgent, j.kind, j.run_at, j.id LIMIT 1)
                    UNION ALL
                    SELECT following.* FROM oldest o CROSS JOIN LATERAL (
                        SELECT j.urgent, j.kind, j.run_at, j.id FROM ub.jobs j
                        WHERE j.status = 'pending' AND (j.urgent, j.kind) > (o.urgent, o.kind)
                        ORDER BY j.urgent, j.kind, j.run_at, j.id LIMIT 1) following
                )
                SELECT o.urgent, o.kind FROM oldest o
                WHERE o.run_at <= now()
                  AND (o.kind = ANY (kinds) OR to_regprocedure('ub.job_' || o.kind || '(jsonb)') IS NOT NULL)
                ORDER BY o.urgent DESC,
                         (SELECT count(*) FROM ub.jobs r WHERE r.status = 'running' AND r.kind = o.kind),
                         array_position(recent, o.kind) NULLS FIRST, o.run_at, o.id
            LOOP
                SELECT c.id INTO job_id FROM ub.jobs c
                WHERE c.status = 'pending' AND c.urgent = turn.urgent AND c.kind = turn.kind AND c.run_at <= now()
                  AND NOT EXISTS (SELECT 1 FROM ub.jobs r WHERE r.unique_key = c.unique_key AND r.status = 'running')
                ORDER BY c.run_at, c.id
                LIMIT 1
                FOR UPDATE OF c SKIP LOCKED;
                EXIT WHEN job_id IS NOT NULL;
            END LOOP;
        END IF;
        EXIT WHEN job_id IS NULL;

        RETURN QUERY UPDATE ub.jobs j
            SET status = 'running', attempts = j.attempts + 1, claims = j.claims + 1,
                locked_until = now() + make_interval(secs => lease_seconds)
            WHERE j.id = job_id
            RETURNING j.*;
    END LOOP;
END
$$;

-- A claim (ub.jobs.claims, as ub.claim_jobs returned it) says whose the job is, not its attempt: those start again when a
-- failed job is run again, while a former instance may still be running it.

-- Called by the backends while they run jobs: extends the lease of these claims. One that is locked now is extended the
-- next time: waiting for it would end the others' leases.
CREATE OR REPLACE FUNCTION ub.extend_jobs(job_ids bigint[], job_claims integer[], lease_seconds integer)
RETURNS void
LANGUAGE sql
SET search_path = pg_catalog
AS $$
    UPDATE ub.jobs SET locked_until = now() + make_interval(secs => lease_seconds)
    WHERE id IN (
        SELECT j.id FROM ub.jobs j
        JOIN unnest(job_ids, job_claims) AS mine (id, claim) ON j.id = mine.id AND j.claims = mine.claim
        WHERE j.status = 'running'
        FOR UPDATE OF j SKIP LOCKED)
$$;

-- Called by the backends every minute, for their log: the kinds of the jobs due for a minute that this instance can't
-- run (no code handler, no SQL handler).
CREATE OR REPLACE FUNCTION ub.unhandled_kinds(kinds text[])
RETURNS SETOF text
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
    SELECT DISTINCT kind FROM ub.jobs
    WHERE status = 'pending' AND run_at < now() - interval '1 minute' AND NOT kind = ANY (kinds)
      AND to_regprocedure('ub.job_' || kind || '(jsonb)') IS NULL
$$;

-- Called by the backends: the attempt succeeded. False if the job isn't this claim's anymore (its lease ended): a SQL
-- handler's transaction is then rolled back.
CREATE OR REPLACE FUNCTION ub.finish_job(job_id bigint, claim integer)
RETURNS boolean
LANGUAGE sql
SET search_path = pg_catalog
AS $$
    WITH done AS (
        UPDATE ub.jobs SET status = 'done', finished_at = now(), locked_until = NULL
        WHERE id = job_id AND claims = claim AND status = 'running'
        RETURNING 1
    )
    SELECT count(*) > 0 FROM done
$$;

-- Called by the backends: the attempt failed. Retried after 5 s, 10 s, 20 s... (at most 1 hour), or failed for good
-- after max_attempts, without retry, or when a newer job with its unique key waits: that one runs instead. Returns what
-- happens next, for their log; null if the job isn't this claim's anymore.
CREATE OR REPLACE FUNCTION ub.fail_job(job_id bigint, claim integer, error text, retry boolean DEFAULT true)
RETURNS text
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
    message text := left(coalesce(error, 'Unknown error'), 2000);
    outcome text := CASE WHEN retry THEN 'no attempt left' ELSE 'not retried' END;
BEGIN
    BEGIN
        UPDATE ub.jobs
        SET status = 'pending', locked_until = NULL, last_error = message,
            run_at = now() + make_interval(secs => least(5 * power(2, attempts - 1), 3600))
        WHERE id = job_id AND claims = claim AND status = 'running' AND attempts < max_attempts AND retry;
        IF FOUND THEN
            RETURN 'will retry';
        END IF;
    EXCEPTION WHEN unique_violation THEN
        outcome := 'a newer job with its unique key runs instead';
    END;
    UPDATE ub.jobs
    SET status = 'failed', locked_until = NULL, last_error = message, finished_at = now()
    WHERE id = job_id AND claims = claim AND status = 'running';
    RETURN CASE WHEN FOUND THEN outcome END;
END
$$;

-- Called by the backends every hour: deletes done and failed jobs finished more than retention_days ago.
CREATE OR REPLACE FUNCTION ub.cleanup_jobs(retention_days integer)
RETURNS integer
LANGUAGE sql
SET search_path = pg_catalog
AS $$
    WITH deleted AS (
        DELETE FROM ub.jobs
        WHERE status IN ('done', 'failed') AND finished_at < now() - make_interval(days => retention_days)
        RETURNING 1
    )
    SELECT CAST(count(*) AS integer) FROM deleted
$$;
