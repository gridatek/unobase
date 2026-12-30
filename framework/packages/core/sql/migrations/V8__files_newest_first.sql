-- A user's files, 100 at a time: read in this order, not all of them and then sorted. It finds them by owner too.
CREATE INDEX files_owner_id_created_at_idx ON ub.files (owner_id, created_at, id);
DROP INDEX ub.files_owner_id_idx;
