-- Demo background jobs (docs/features/jobs.md, "In the demo").
--
-- Creating a project enqueues three jobs, run after the request as the project's owner:
--   - summarize_project: a SQL handler (below), fills the project's summary;
--   - announce_project: a code handler in the demo backend (backend/src/main.ts), logs a line;
--   - an email to the owner (docs/features/email.md): ub_email.send_to_user, a send_email job sent by the backend.

CREATE OR REPLACE FUNCTION protected.projects_jobs()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM ub_jobs.enqueue('summarize_project', jsonb_build_object('id', NEW.id));
    PERFORM ub_jobs.enqueue('announce_project', jsonb_build_object('id', NEW.id));
    PERFORM ub_email.send_to_user(
        NEW.owner_id,
        format('Your project "%s" is ready', NEW.name),
        format(E'Hello,\n\nYour project "%s" was created.\n\n- The Unobase demo', NEW.name));
    RETURN NEW;
END
$$;

CREATE OR REPLACE TRIGGER projects_jobs
    AFTER INSERT ON protected.projects
    FOR EACH ROW EXECUTE FUNCTION protected.projects_jobs();

-- Runs as the owner: it finds only their project.
CREATE OR REPLACE FUNCTION protected.job_summarize_project(payload jsonb)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
    project protected.projects;
BEGIN
    SELECT * INTO project FROM protected.projects
    WHERE id = CAST(payload ->> 'id' AS uuid) AND owner_id = ub_auth.user_id();
    IF NOT FOUND THEN
        RETURN; -- deleted meanwhile
    END IF;
    UPDATE protected.projects
    SET summary = format('"%s", created on %s UTC by you.', project.name,
                         to_char(project.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD at HH24:MI'))
    WHERE id = project.id;
END
$$;

-- A recurring job: every night at 03:00 UTC, run as system (the application account, without a user: RLS would
-- hide every project, but it can read ub_auth.users).
CREATE OR REPLACE FUNCTION protected.job_count_users(payload jsonb)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE LOG 'Demo: % users', (SELECT count(*) FROM ub_auth.users);
END
$$;

SELECT ub_jobs.schedule('demo_nightly', '0 3 * * *', 'count_users');
