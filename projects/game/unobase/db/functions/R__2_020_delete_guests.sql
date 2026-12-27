-- Every night, the guests who can't come back (their session is over) and never signed up, with their players.
CREATE OR REPLACE FUNCTION ub.job_delete_guests(payload jsonb)
RETURNS void
LANGUAGE sql
AS $$
    DELETE FROM ub.users u
    WHERE u.is_anonymous
      AND NOT EXISTS (SELECT 1 FROM ub.sessions s WHERE s.user_id = u.id AND s.expires_at > now())
$$;

SELECT ub.schedule_job('delete_guests', '0 4 * * *', 'delete_guests');
