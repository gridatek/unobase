-- Realtime (framework migration: never edited once released, see docs/migrations.md). See docs/realtime.md.
-- Like ub_auth and ub_storage, the ub_realtime schema is reserved to the application: the afterMigrate callback gives
-- its
-- tables to the application account only, never to the request roles (anon, authenticated).

CREATE SCHEMA IF NOT EXISTS ub_realtime;

-- Stored events, published from SQL with ub_realtime.publish() in the same transaction as the change.
-- The backends read them in (tx, id) order, only from finished transactions, so none is skipped; a client that
-- reconnects resumes after the last event it received. Deleted by the backends after the retention period.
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

-- Presence in live channels (WebSocket): one row per connection and channel, refreshed by heartbeats; rows not seen
-- for a while are removed, so a backend that crashes leaves no ghosts.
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
