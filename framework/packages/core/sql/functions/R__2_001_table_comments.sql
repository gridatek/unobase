-- What the framework's tables are, for whoever reads the database (psql's \d+). Here, not in the migrations: a
-- migration is never edited once released, and these can be corrected.

COMMENT ON COLUMN ub.files.public IS 'In the public store: anyone can read it, without logging in.';

COMMENT ON TABLE ub.deleted_files
    IS 'Files whose content the backend has yet to remove from the storage. See docs/features/storage.md.';
COMMENT ON COLUMN ub.deleted_files.remove_at IS 'Not before: a minute later each time the storage fails.';

COMMENT ON TABLE ub.events
    IS 'Realtime messages kept for apps that come back (ub.publish). See docs/features/realtime.md.';
COMMENT ON COLUMN ub.events.tx
    IS 'The publishing transaction: delivery order, and only finished transactions are read.';

COMMENT ON TABLE ub.presence IS 'Who is in each realtime channel. See docs/features/realtime.md.';

COMMENT ON TABLE ub.jobs
    IS 'Background jobs, enqueued with ub.enqueue_job() and run by the backends. See docs/features/jobs.md.';
COMMENT ON COLUMN ub.jobs.claims
    IS 'How many times a backend took it. Never reset, unlike attempts: whoever has the last one has the job.';
COMMENT ON COLUMN ub.jobs.locked_until
    IS 'While running: the lease, extended by its instance. After it, another instance takes the job again.';
COMMENT ON COLUMN ub.jobs.unique_key
    IS 'At most one pending job and one running per key: the pending one starts after the running one.';

COMMENT ON TABLE ub.schedules IS 'Recurring jobs, declared with ub.schedule_job(). See docs/features/jobs.md.';
