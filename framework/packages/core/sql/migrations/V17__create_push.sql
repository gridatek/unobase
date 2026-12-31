CREATE TABLE ub.push_subscriptions (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      uuid        NOT NULL REFERENCES ub.users (id) ON DELETE CASCADE,
    session_id   uuid        REFERENCES ub.sessions (id) ON DELETE CASCADE,
    external_sid text,
    endpoint     text        NOT NULL UNIQUE,
    p256dh       text        NOT NULL,
    auth         text        NOT NULL,
    public_key   text        NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX push_subscriptions_user_id_idx ON ub.push_subscriptions (user_id, created_at);
CREATE INDEX push_subscriptions_session_id_idx ON ub.push_subscriptions (session_id);
CREATE INDEX push_subscriptions_external_sid_idx ON ub.push_subscriptions (external_sid) WHERE external_sid IS NOT NULL;

CREATE TABLE ub.push_key (
    public_key text,
    only_one   boolean PRIMARY KEY DEFAULT true CHECK (only_one)
);

INSERT INTO ub.push_key DEFAULT VALUES;
