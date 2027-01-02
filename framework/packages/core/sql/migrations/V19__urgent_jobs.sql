ALTER TABLE ub.jobs ADD COLUMN urgent boolean NOT NULL DEFAULT false;

DROP INDEX ub.jobs_due_idx;
CREATE INDEX jobs_due_idx ON ub.jobs (urgent, kind, run_at, id) WHERE status = 'pending';

DROP FUNCTION IF EXISTS ub.enqueue_job(text, jsonb, timestamptz, text, integer);
DROP FUNCTION IF EXISTS ub.claim_jobs(text[], integer, integer);
DROP FUNCTION IF EXISTS ub.enqueue_email(text, text, text, text, jsonb, interval);
