CREATE TABLE ub_auth.ended_sessions (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    sid        text,
    subject    text,
    ended_at   timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    CHECK (sid IS NOT NULL OR subject IS NOT NULL)
);

CREATE INDEX ended_sessions_expires_at_idx ON ub_auth.ended_sessions (expires_at);
