-- Tickets: a customer opens one, the agents answer. Typing and who is there go through the ticket's channel, from the
-- browsers, without SQL (docs/features/realtime.md).

-- A new message, and the ticket closed, to its open pages; every ticket, to the agents' list. They read them again.
SELECT ub.publish_changes('public.messages', 'ticket:{ticket_id}');
SELECT ub.publish_changes('public.tickets', 'ticket:{id}', columns => ARRAY['id', 'status']);
SELECT ub.publish_changes('public.tickets', 'agents');

-- What the functions answer: views, whose columns give the frontend its types (docs/database/types.md). With the caller's
-- rights (security_invoker): the tables' policies apply to them. The customer's address is for the customer, or an agent
-- (ub.user_email).
CREATE OR REPLACE VIEW public.ticket_details WITH (security_invoker = true) AS
    SELECT t.id, t.subject, t.status, ub.user_email(t.user_id, 'agent') AS customer_email, t.created_at, t.updated_at
    FROM public.tickets t;

CREATE OR REPLACE VIEW public.conversation WITH (security_invoker = true) AS
    SELECT m.id, m.ticket_id, m.from_agent, m.user_id = ub.user_id() AS mine, m.body, m.created_at,
           m.file_id, m.file_name
    FROM public.messages m;

COMMENT ON VIEW public.ticket_details IS 'The tickets, with their customer''s address.';
COMMENT ON VIEW public.conversation IS 'The messages of the tickets, the caller''s own marked.';
-- PostgreSQL can't tell for a computed column (docs/database/types.md).
COMMENT ON COLUMN public.conversation.mine IS '@notNull';

-- Exposed at POST /api/rpc/open_ticket
CREATE OR REPLACE FUNCTION fn.open_ticket(subject text, body text)
RETURNS public.ticket_details
LANGUAGE plpgsql
AS $$
DECLARE
    ticket_id uuid;
    opened public.ticket_details;
BEGIN
    INSERT INTO public.tickets (user_id, subject) VALUES (ub.user_id(), open_ticket.subject)
    RETURNING id INTO ticket_id;
    INSERT INTO public.messages (ticket_id, user_id, body) VALUES (ticket_id, ub.user_id(), open_ticket.body);
    SELECT * INTO opened FROM public.ticket_details t WHERE t.id = ticket_id;
    RETURN opened;
END;
$$;

COMMENT ON FUNCTION fn.open_ticket(text, text) IS 'Opens a ticket with its first message; the agents see it at once.';

-- Exposed at POST /api/rpc/my_tickets
CREATE OR REPLACE FUNCTION fn.my_tickets()
RETURNS SETOF public.ticket_details
LANGUAGE sql
STABLE
AS $$
    SELECT d.* FROM public.ticket_details d
    JOIN public.tickets t ON t.id = d.id
    WHERE t.user_id = ub.user_id()
    ORDER BY d.updated_at DESC
$$;

COMMENT ON FUNCTION fn.my_tickets() IS 'My tickets, the last updated first.';

-- Exposed at POST /api/rpc/all_tickets — agents only.
CREATE OR REPLACE FUNCTION fn.all_tickets()
RETURNS SETOF public.ticket_details
LANGUAGE plpgsql
STABLE
AS $$
BEGIN
    PERFORM ub.has_role_or_throw('agent');
    RETURN QUERY
        SELECT * FROM public.ticket_details t
        ORDER BY t.status = 'closed', t.updated_at DESC
        LIMIT 200;
END;
$$;

COMMENT ON FUNCTION fn.all_tickets() IS 'Agents: the last 200 tickets, open ones first.';

-- Exposed at POST /api/rpc/ticket_messages
CREATE OR REPLACE FUNCTION fn.ticket_messages(ticket_id uuid)
RETURNS SETOF public.conversation
LANGUAGE plpgsql
STABLE
AS $$
BEGIN
    -- The customer's own tickets, or any for an agent.
    IF NOT EXISTS (
        SELECT 1 FROM public.tickets t
        WHERE t.id = ticket_messages.ticket_id AND (t.user_id = ub.user_id() OR ub.has_role('agent'))
    ) THEN
        RAISE EXCEPTION 'No ticket %', ticket_id USING ERRCODE = 'P0002';
    END IF;
    RETURN QUERY
        SELECT * FROM public.conversation m
        WHERE m.ticket_id = ticket_messages.ticket_id
        ORDER BY m.created_at;
END;
$$;

COMMENT ON FUNCTION fn.ticket_messages(uuid) IS 'The messages of a ticket, oldest first.';

-- Exposed at POST /api/rpc/reply
CREATE OR REPLACE FUNCTION fn.reply(ticket_id uuid, body text, file_id uuid DEFAULT NULL, file_name text DEFAULT NULL)
RETURNS public.conversation
LANGUAGE plpgsql
AS $$
DECLARE
    ticket public.tickets;
    message_id uuid;
    written public.conversation;
BEGIN
    SELECT * INTO ticket FROM public.tickets t
    WHERE t.id = reply.ticket_id AND (t.user_id = ub.user_id() OR ub.has_role('agent'));
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No ticket %', ticket_id USING ERRCODE = 'P0002';
    END IF;
    IF ticket.status = 'closed' THEN
        RAISE EXCEPTION 'This ticket is closed' USING ERRCODE = 'P0001';
    END IF;
    -- The caller's own upload: with someone else's, naming it here would be enough to read it.
    IF reply.file_id IS NOT NULL AND NOT ub.claim_upload(reply.file_id, 'attachments') THEN
        RAISE EXCEPTION 'Send the file again' USING ERRCODE = 'P0001';
    END IF;
    INSERT INTO public.messages (ticket_id, user_id, from_agent, body, file_id, file_name)
    VALUES (ticket.id, ub.user_id(), ticket.user_id <> ub.user_id() AND ub.has_role('agent'), reply.body,
            reply.file_id, reply.file_name)
    RETURNING id INTO message_id;
    UPDATE public.tickets t SET updated_at = now() WHERE t.id = ticket.id;
    SELECT * INTO written FROM public.conversation m WHERE m.id = message_id;
    RETURN written;
END;
$$;

COMMENT ON FUNCTION fn.reply(uuid, text, uuid, text) IS 'Writes on a ticket, with a file or not: its open pages show the message at once.';

-- Exposed at POST /api/rpc/close_ticket
CREATE OR REPLACE FUNCTION fn.close_ticket(ticket_id uuid)
RETURNS public.ticket_details
LANGUAGE plpgsql
AS $$
DECLARE
    closed public.ticket_details;
BEGIN
    UPDATE public.tickets t SET status = 'closed', updated_at = now()
    WHERE t.id = close_ticket.ticket_id AND (t.user_id = ub.user_id() OR ub.has_role('agent'))
    RETURNING t.id INTO closed.id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No ticket %', ticket_id USING ERRCODE = 'P0002';
    END IF;
    SELECT * INTO closed FROM public.ticket_details t WHERE t.id = close_ticket.ticket_id;
    RETURN closed;
END;
$$;

COMMENT ON FUNCTION fn.close_ticket(uuid) IS 'Closes a ticket (its customer, or an agent).';
