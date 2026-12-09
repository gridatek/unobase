-- What the framework's tables are, for whoever reads the database (psql's \d+). Here, not in the migrations: a
-- migration is never edited once released, and these can be corrected.

COMMENT ON COLUMN ub_storage.files.public IS 'In the public store: anyone can read it, without logging in.';

COMMENT ON TABLE ub_realtime.events
    IS 'Realtime events, delivered over SSE (GET /realtime/events). See docs/features/realtime.md.';
COMMENT ON COLUMN ub_realtime.events.tx
    IS 'The publishing transaction: delivery order, and only finished transactions are read.';

COMMENT ON TABLE ub_realtime.presence IS 'Who is in each live channel (WebSocket). See docs/features/realtime.md.';

COMMENT ON TABLE ub_jobs.jobs
    IS 'Background jobs, enqueued with ub_jobs.enqueue() and run by the backends. See docs/features/jobs.md.';
COMMENT ON COLUMN ub_jobs.jobs.locked_until
    IS 'While running: the lease. After it, another instance takes the job again.';

COMMENT ON TABLE ub_jobs.schedules IS 'Recurring jobs, declared with ub_jobs.schedule(). See docs/features/jobs.md.';
