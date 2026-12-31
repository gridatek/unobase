CREATE UNLOGGED TABLE ub.call_counts (
    key       text        PRIMARY KEY,
    count     integer     NOT NULL,
    resets_at timestamptz NOT NULL
);

CREATE INDEX call_counts_resets_at_idx ON ub.call_counts (resets_at);
