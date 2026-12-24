-- What the framework's tables are, for whoever reads the database (psql's \d+). Here, not in the migrations: a
-- migration is never edited once released, and these can be corrected.

-- The auth tables are Better Auth's, as its own generator writes them (docs/auth/better-auth.md, "Database"), but these two:
-- its own keep the token ("on delete set null").
COMMENT ON COLUMN ub."oauthRefreshToken"."sessionId"
    IS 'Deleted with the session: logging out of the login app logs the user out of every app. See docs/auth/login-server.md.';
COMMENT ON COLUMN ub."oauthAccessToken"."sessionId" IS 'Deleted with the session, as the refresh tokens.';

COMMENT ON COLUMN ub.files.public IS 'In the public store: anyone can read it, without logging in.';

COMMENT ON TABLE ub.events
    IS 'Realtime events, delivered over SSE (GET /realtime/events). See docs/features/realtime.md.';
COMMENT ON COLUMN ub.events.tx
    IS 'The publishing transaction: delivery order, and only finished transactions are read.';

COMMENT ON TABLE ub.presence IS 'Who is in each live channel (WebSocket). See docs/features/realtime.md.';

COMMENT ON TABLE ub.jobs
    IS 'Background jobs, enqueued with ub.enqueue_job() and run by the backends. See docs/features/jobs.md.';
COMMENT ON COLUMN ub.jobs.locked_until
    IS 'While running: the lease. After it, another instance takes the job again.';

COMMENT ON TABLE ub.schedules IS 'Recurring jobs, declared with ub.schedule_job(). See docs/features/jobs.md.';
