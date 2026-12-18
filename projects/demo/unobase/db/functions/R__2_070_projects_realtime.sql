-- Realtime events for projects (docs/features/realtime.md): the owner's other tabs and devices see their project list change,
-- and subscribers of a project's channel learn that it was deleted.
CREATE OR REPLACE FUNCTION protected.projects_realtime()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM ub_realtime.notify_user(NEW.owner_id, 'project_created', jsonb_build_object('id', NEW.id));
        RETURN NEW;
    END IF;
    -- DELETE
    PERFORM ub_realtime.notify_user(OLD.owner_id, 'project_deleted', jsonb_build_object('id', OLD.id));
    PERFORM ub_realtime.publish('project:' || OLD.id, 'project_deleted', jsonb_build_object('id', OLD.id));
    RETURN OLD;
END
$$;

CREATE OR REPLACE TRIGGER projects_realtime
    AFTER INSERT OR DELETE ON protected.projects
    FOR EACH ROW EXECUTE FUNCTION protected.projects_realtime();
