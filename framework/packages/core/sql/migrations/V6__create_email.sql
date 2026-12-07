-- Email (framework migration: never edited once released, see docs/migrations.md). See docs/email.md.
-- No tables: an email is a background job of kind send_email (docs/jobs.md), sent by the backend over SMTP. The
-- schema holds the functions that enqueue it: ub_email.send() and ub_email.send_to_user()
-- (framework/packages/core/sql/functions/R__1_019_email.sql).

CREATE SCHEMA IF NOT EXISTS ub_email;
