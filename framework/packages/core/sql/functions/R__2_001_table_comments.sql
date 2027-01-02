-- What the framework's tables are, for whoever reads the database (psql's \d+). Here, not in the migrations: a
-- migration is never edited once released, and these can be corrected.

COMMENT ON COLUMN ub.files.store
    IS 'Where its content is: local, local/public, or the address of its bucket. Change it when you move the files.';
COMMENT ON COLUMN ub.files.public IS 'In the public store: anyone can read it, without logging in.';
COMMENT ON COLUMN ub.files.owner_id IS 'The uploader, or null when the application took ownership.';
COMMENT ON COLUMN ub.files.bucket IS 'Logical upload rules. The physical storage location is in store.';
COMMENT ON COLUMN ub.files.expires_at IS 'Remove after this time unless claimed first. Null for permanent files.';

COMMENT ON TABLE ub.deleted_files
    IS 'Contents to remove from the storage: of deleted files, and of uploads until they finish. See docs/features/storage.md.';
COMMENT ON COLUMN ub.deleted_files.remove_at IS 'Not before: an hour for an upload to finish, a minute for a removal.';

COMMENT ON TABLE ub.events
    IS 'Realtime messages kept for apps that come back (ub.publish). See docs/features/realtime.md.';
COMMENT ON COLUMN ub.events.tx
    IS 'The publishing transaction: delivery order, and only finished transactions are read.';

COMMENT ON TABLE ub.presence IS 'Who is in each realtime channel. See docs/features/realtime.md.';

-- Not in ub.rate_limits, Better Auth's: it deletes what is older than its own limits. UNLOGGED: written at each call, and
-- lost by a crash of PostgreSQL without harm.
COMMENT ON TABLE ub.call_counts
    IS 'How many calls each user or visitor made, until resets_at (@rate-limit). See docs/get-started/backend.md.';

COMMENT ON TABLE ub.call_answers
    IS 'What the calls with an Idempotency-Key answered, for a day: sent again, they get it. See docs/get-started/backend.md.';
COMMENT ON COLUMN ub.call_answers.call IS 'A hash of what was called and its arguments: the key is refused for another call.';

COMMENT ON TABLE ub.jobs
    IS 'Background jobs, enqueued with ub.enqueue_job() and run by the backends. See docs/features/jobs.md.';
COMMENT ON COLUMN ub.jobs.claims
    IS 'How many times a backend took it. Never reset, unlike attempts: whoever has the last one has the job.';
COMMENT ON COLUMN ub.jobs.locked_until
    IS 'While running: the lease, extended by its instance. After it, another instance takes the job again.';
COMMENT ON COLUMN ub.jobs.urgent
    IS 'Someone waits for it: it goes before the jobs that aren''t. The accounts'' emails are.';
COMMENT ON COLUMN ub.jobs.unique_key
    IS 'At most one pending job and one running per key: the pending one starts after the running one.';

COMMENT ON TABLE ub.schedules IS 'Recurring jobs, declared with ub.schedule_job(). See docs/features/jobs.md.';
