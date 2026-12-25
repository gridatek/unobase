-- Accounts whose address was never confirmed: deleted after 30 days, every night at 03:00 UTC (docs/features/jobs.md).
CREATE OR REPLACE FUNCTION ub.job_delete_unconfirmed_accounts(payload jsonb)
RETURNS void
LANGUAGE sql
AS $$
    DELETE FROM ub.users WHERE NOT email_verified AND created_at < now() - interval '30 days'
$$;

SELECT ub.schedule_job('unconfirmed_accounts', '0 3 * * *', 'delete_unconfirmed_accounts');
