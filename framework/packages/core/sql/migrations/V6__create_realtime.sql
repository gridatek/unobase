CREATE TABLE ub.events (
    id         bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tx         xid8        NOT NULL DEFAULT pg_current_xact_id(),
    channel    text        NOT NULL,
    event      text        NOT NULL,
    payload    jsonb       NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX events_tx_id_idx ON ub.events (tx, id);
CREATE INDEX events_created_at_idx ON ub.events (created_at);

CREATE TABLE ub.presence (
    channel       text        NOT NULL,
    connection_id uuid        NOT NULL,
    user_id       uuid        REFERENCES ub.users (id) ON DELETE CASCADE,
    state         jsonb       NOT NULL DEFAULT '{}',
    seen_at       timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (channel, connection_id)
);

CREATE INDEX presence_seen_at_idx ON ub.presence (seen_at);
