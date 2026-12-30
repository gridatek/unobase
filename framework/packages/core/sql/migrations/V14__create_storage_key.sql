CREATE TABLE ub.storage_key (
    key      bytea   NOT NULL DEFAULT uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid()),
    only_one boolean PRIMARY KEY DEFAULT true CHECK (only_one)
);

INSERT INTO ub.storage_key DEFAULT VALUES;
