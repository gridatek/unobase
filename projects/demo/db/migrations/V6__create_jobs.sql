-- Background jobs (starter migration — owned by the project, change freely). See docs/jobs.md.
-- Like ub_auth, ub_storage and ub_realtime, the ub_jobs schema is reserved to the application: the afterMigrate
-- callback gives
-- its tables to the application account only. Request roles enqueue through ub_jobs.enqueue() (SECURITY DEFINER).

CREATE SCHEMA IF NOT EXISTS ub_jobs;

-- SQL handlers: a function ub_jobs_handlers.<kind>(payload jsonb) runs the jobs of that kind (docs/jobs.md).
CREATE SCHEMA IF NOT EXISTS ub_jobs_handlers;

CREATE TABLE ub_jobs.jobs (
    id           bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kind         text        NOT NULL CHECK (kind ~ '^[a-z][a-z0-9_]{0,62}$'),
    payload      jsonb       NOT NULL DEFAULT '{}',
    -- Who the job runs as: the user who enqueued it, anon, or the application account (system).
    run_as       text        NOT NULL CHECK (run_as IN ('user', 'anon', 'system')),
    user_id      uuid        REFERENCES ub_auth.users (id) ON DELETE CASCADE,
    status       text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed')),
    attempts     integer     NOT NULL DEFAULT 0,
    max_attempts integer     NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 100),
    run_at       timestamptz NOT NULL DEFAULT now(),
    locked_until timestamptz,
    unique_key   text        CHECK (length(unique_key) <= 200),
    last_error   text,
    created_at   timestamptz NOT NULL DEFAULT now(),
    finished_at  timestamptz,
    CHECK ((run_as = 'user') = (user_id IS NOT NULL))
);

CREATE INDEX jobs_due_idx ON ub_jobs.jobs (run_at, id) WHERE status = 'pending';
CREATE INDEX jobs_lease_idx ON ub_jobs.jobs (locked_until) WHERE status = 'running';
CREATE INDEX jobs_finished_idx ON ub_jobs.jobs (finished_at) WHERE status IN ('done', 'failed');
CREATE INDEX jobs_user_id_idx ON ub_jobs.jobs (user_id);
CREATE UNIQUE INDEX jobs_unique_key_idx ON ub_jobs.jobs (unique_key) WHERE status IN ('pending', 'running');

COMMENT ON TABLE ub_jobs.jobs
    IS 'Background jobs, enqueued with ub_jobs.enqueue() and run by the backends. See docs/jobs.md.';
COMMENT ON COLUMN ub_jobs.jobs.locked_until
    IS 'While running: the lease. After it, another instance takes the job again.';

-- Recurring jobs (cron, UTC): each run creates one job, run as system.
CREATE TABLE ub_jobs.schedules (
    name        text        PRIMARY KEY CHECK (name ~ '^[a-z][a-z0-9_]{0,62}$'),
    cron        text        NOT NULL,
    kind        text        NOT NULL CHECK (kind ~ '^[a-z][a-z0-9_]{0,62}$'),
    payload     jsonb       NOT NULL DEFAULT '{}',
    next_run_at timestamptz NOT NULL,
    last_run_at timestamptz
);

COMMENT ON TABLE ub_jobs.schedules IS 'Recurring jobs, declared with ub_jobs.schedule(). See docs/jobs.md.';
