-- Recurring jobs (docs/features/jobs.md): cron in UTC, declared in SQL, run by whichever backend instance takes them.
--
--   SELECT ub.schedule_job('nightly_cleanup', '0 3 * * *', 'delete_old_drafts');
--   SELECT ub.unschedule_job('nightly_cleanup');
--
-- These functions run with the caller's rights: the owner (migrations) and the application account.

-- The values of one cron field: *, n, a-b, with an optional /step, comma-separated.
CREATE OR REPLACE FUNCTION ub.cron_values(field text, low integer, high integer)
RETURNS integer[]
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog
AS $$
DECLARE
    part   text;
    m      text[];
    a      integer;
    b      integer;
    step   integer;
    result integer[] := '{}';
BEGIN
    FOREACH part IN ARRAY string_to_array(field, ',') LOOP
        m := regexp_match(part, '^(\*|(\d{1,2})(?:-(\d{1,2}))?)(?:/(\d{1,2}))?$');
        IF m IS NULL THEN
            RAISE EXCEPTION 'Invalid cron field "%"', field USING ERRCODE = '22023';
        END IF;
        IF m[1] = '*' THEN
            a := low;
            b := high;
        ELSE
            a := CAST(m[2] AS integer);
            -- n/step: from n to the end of the range.
            b := coalesce(CAST(m[3] AS integer), CASE WHEN m[4] IS NULL THEN a ELSE high END);
        END IF;
        step := coalesce(CAST(m[4] AS integer), 1);
        IF a < low OR b > high OR a > b OR step < 1 THEN
            RAISE EXCEPTION 'Invalid cron field "%": values from % to %', field, low, high USING ERRCODE = '22023';
        END IF;
        result := result || ARRAY(SELECT generate_series(a, b, step));
    END LOOP;
    RETURN ARRAY(SELECT DISTINCT v FROM unnest(result) v ORDER BY v);
END
$$;

-- The first time after `after` (excluded) matching a cron expression, in UTC: minute hour day-of-month month
-- day-of-week (0 or 7 = Sunday), or @hourly, @daily, @weekly, @monthly, @yearly. As in cron, when both day fields
-- are restricted (neither starts with *), a day matching either matches; otherwise a day must match both.
CREATE OR REPLACE FUNCTION ub.next_run(cron text, after timestamptz)
RETURNS timestamptz
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog
AS $$
DECLARE
    f        text[];
    minutes  integer[];
    hours    integer[];
    doms     integer[];
    months   integer[];
    dows     integer[];
    either   boolean;
    dom_ok   boolean;
    dow_ok   boolean;
    t        timestamp;
    give_up  timestamp;
BEGIN
    f := regexp_split_to_array(
        CASE lower(trim(coalesce(cron, '')))
            WHEN '@hourly' THEN '0 * * * *'
            WHEN '@daily' THEN '0 0 * * *'
            WHEN '@midnight' THEN '0 0 * * *'
            WHEN '@weekly' THEN '0 0 * * 0'
            WHEN '@monthly' THEN '0 0 1 * *'
            WHEN '@yearly' THEN '0 0 1 1 *'
            WHEN '@annually' THEN '0 0 1 1 *'
            ELSE trim(coalesce(cron, ''))
        END, '\s+');
    IF array_length(f, 1) IS DISTINCT FROM 5 THEN
        RAISE EXCEPTION 'Invalid cron expression "%": 5 fields expected (minute hour day-of-month month day-of-week, UTC)',
            cron USING ERRCODE = '22023';
    END IF;
    minutes := ub.cron_values(f[1], 0, 59);
    hours := ub.cron_values(f[2], 0, 23);
    doms := ub.cron_values(f[3], 1, 31);
    months := ub.cron_values(f[4], 1, 12);
    dows := ARRAY(SELECT DISTINCT CASE WHEN d = 7 THEN 0 ELSE d END FROM unnest(ub.cron_values(f[5], 0, 7)) d);
    either := NOT (f[3] LIKE '*%' OR f[5] LIKE '*%');

    t := date_trunc('minute', after AT TIME ZONE 'UTC') + interval '1 minute';
    -- The calendar starts again after 400 years: what isn't in them never comes. A February 29 on a Sunday takes up to 40.
    give_up := t + interval '400 years';
    WHILE t < give_up LOOP
        IF NOT CAST(extract(month FROM t) AS integer) = ANY (months) THEN
            t := date_trunc('month', t) + interval '1 month';
            CONTINUE;
        END IF;
        dom_ok := CAST(extract(day FROM t) AS integer) = ANY (doms);
        dow_ok := CAST(extract(dow FROM t) AS integer) = ANY (dows);
        IF NOT (dom_ok AND dow_ok OR either AND (dom_ok OR dow_ok)) THEN
            t := date_trunc('day', t) + interval '1 day';
            CONTINUE;
        END IF;
        IF NOT CAST(extract(hour FROM t) AS integer) = ANY (hours) THEN
            t := date_trunc('hour', t) + interval '1 hour';
            CONTINUE;
        END IF;
        IF NOT CAST(extract(minute FROM t) AS integer) = ANY (minutes) THEN
            t := t + interval '1 minute';
            CONTINUE;
        END IF;
        RETURN t AT TIME ZONE 'UTC';
    END LOOP;
    RAISE EXCEPTION 'Cron expression "%" never matches', cron USING ERRCODE = '22023';
END
$$;

-- Declares (or changes) a recurring job. The same cron again keeps the next run time; a new cron starts from now.
-- Returns the next run time.
CREATE OR REPLACE FUNCTION ub.schedule_job(name text, cron text, kind text, payload jsonb DEFAULT '{}')
RETURNS timestamptz
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
#variable_conflict use_column
DECLARE
    next_at timestamptz := ub.next_run(schedule_job.cron, now());
BEGIN
    payload := coalesce(payload, '{}');
    PERFORM ub.check_job(schedule_job.kind, schedule_job.payload);
    INSERT INTO ub.schedules AS s (name, cron, kind, payload, next_run_at)
    VALUES (schedule_job.name, schedule_job.cron, schedule_job.kind, schedule_job.payload, next_at)
    ON CONFLICT (name) DO UPDATE
        SET cron = EXCLUDED.cron,
            kind = EXCLUDED.kind,
            payload = EXCLUDED.payload,
            next_run_at = CASE WHEN s.cron = EXCLUDED.cron THEN s.next_run_at ELSE EXCLUDED.next_run_at END
    RETURNING s.next_run_at INTO next_at;
    RETURN next_at;
END
$$;

-- Removes a recurring job. False if there was none of that name.
CREATE OR REPLACE FUNCTION ub.unschedule_job(name text)
RETURNS boolean
LANGUAGE sql
SET search_path = pg_catalog
AS $$
    WITH deleted AS (DELETE FROM ub.schedules s WHERE s.name = unschedule_job.name RETURNING 1)
    SELECT count(*) > 0 FROM deleted
$$;

-- Called by the backends every few seconds: one job per due schedule (run as system), then its next run time.
-- Instances never create the same run twice (SKIP LOCKED); while the previous run is pending or running, the next is
-- skipped. Returns how many jobs were created.
CREATE OR REPLACE FUNCTION ub.enqueue_due_jobs()
RETURNS integer
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
    due     record;
    created integer := 0;
    n       integer;
BEGIN
    FOR due IN
        SELECT * FROM ub.schedules WHERE next_run_at <= now() ORDER BY next_run_at FOR UPDATE SKIP LOCKED
    LOOP
        -- Both statuses in one look: the previous run may be going from one to the other.
        INSERT INTO ub.jobs (kind, payload, run_as, unique_key)
        SELECT due.kind, due.payload, 'system', 'schedule:' || due.name
        WHERE NOT EXISTS (
            SELECT 1 FROM ub.jobs WHERE unique_key = 'schedule:' || due.name AND status IN ('pending', 'running'))
        ON CONFLICT DO NOTHING;
        GET DIAGNOSTICS n = ROW_COUNT;
        created := created + n;
        UPDATE ub.schedules SET last_run_at = now(), next_run_at = ub.next_run(due.cron, now())
        WHERE schedules.name = due.name;
    END LOOP;
    IF created > 0 THEN
        PERFORM pg_notify('unobase_jobs', '');
    END IF;
    RETURN created;
END
$$;
