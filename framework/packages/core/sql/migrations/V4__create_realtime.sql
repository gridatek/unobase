CREATE SCHEMA IF NOT EXISTS ub_realtime;

CREATE TABLE ub_realtime.events (
    id         bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tx         xid8        NOT NULL DEFAULT pg_current_xact_id(),
    channel    text        NOT NULL,
    event      text        NOT NULL,
    payload    jsonb       NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX events_tx_id_idx ON ub_realtime.events (tx, id);
CREATE INDEX events_created_at_idx ON ub_realtime.events (created_at);

COMMENT ON TABLE ub_realtime.events
    IS 'Realtime events, delivered over SSE (GET /realtime/events). See docs/realtime.md.';
COMMENT ON COLUMN ub_realtime.events.tx
    IS 'The publishing transaction: delivery order, and only finished transactions are read.';

CREATE TABLE ub_realtime.presence (
    channel       text        NOT NULL,
    connection_id uuid        NOT NULL,
    user_id       uuid        REFERENCES ub_auth.users (id) ON DELETE CASCADE,
    state         jsonb       NOT NULL DEFAULT '{}',
    seen_at       timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (channel, connection_id)
);

CREATE INDEX presence_seen_at_idx ON ub_realtime.presence (seen_at);

COMMENT ON TABLE ub_realtime.presence IS 'Who is in each live channel (WebSocket). See docs/realtime.md.';
