CREATE TABLE ub.jobs (
    id           bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kind         text        NOT NULL CHECK (kind ~ '^[a-z][a-z0-9_]{0,58}$'),
    payload      jsonb       NOT NULL DEFAULT '{}',
    run_as       text        NOT NULL CHECK (run_as IN ('user', 'anonymous', 'system')),
    user_id      uuid        REFERENCES ub.users (id) ON DELETE CASCADE,
    status       text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed')),
    attempts     integer     NOT NULL DEFAULT 0,
    claims       integer     NOT NULL DEFAULT 0,
    max_attempts integer     NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 100),
    run_at       timestamptz NOT NULL DEFAULT now(),
    locked_until timestamptz,
    unique_key   text        CHECK (length(unique_key) <= 200),
    last_error   text,
    created_at   timestamptz NOT NULL DEFAULT now(),
    finished_at  timestamptz,
    CHECK ((run_as = 'user') = (user_id IS NOT NULL))
);

CREATE INDEX jobs_due_idx ON ub.jobs (run_at, id) WHERE status = 'pending';
CREATE INDEX jobs_lease_idx ON ub.jobs (locked_until) WHERE status = 'running';
CREATE INDEX jobs_finished_idx ON ub.jobs (finished_at) WHERE status IN ('done', 'failed');
CREATE INDEX jobs_user_id_idx ON ub.jobs (user_id);
CREATE UNIQUE INDEX jobs_unique_key_idx ON ub.jobs (unique_key, status) WHERE status IN ('pending', 'running');

CREATE TABLE ub.schedules (
    name        text        PRIMARY KEY CHECK (name ~ '^[a-z][a-z0-9_]{0,62}$'),
    cron        text        NOT NULL,
    kind        text        NOT NULL CHECK (kind ~ '^[a-z][a-z0-9_]{0,58}$'),
    payload     jsonb       NOT NULL DEFAULT '{}',
    next_run_at timestamptz NOT NULL,
    last_run_at timestamptz
);
