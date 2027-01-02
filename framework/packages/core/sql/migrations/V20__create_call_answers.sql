CREATE TABLE ub.call_answers (
    user_id    uuid        NOT NULL REFERENCES ub.users (id) ON DELETE CASCADE,
    key        text        NOT NULL,
    call       text        NOT NULL,
    answer     text,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, key)
);

CREATE INDEX call_answers_created_at_idx ON ub.call_answers (created_at);
