-- Tickets: a customer opens one, the agents answer. Each new message is an event on the ticket's channel (the
-- open pages re-read it, docs/features/realtime.md); typing and who is there go through the ticket's live channel, from the
-- browsers, without SQL.

-- What the functions answer: never null, but the customer's address (docs/database/openapi.md, "Hints").
COMMENT ON TYPE protected.ticket_view IS E'A ticket.\n@not-null id, subject, status, created_at, updated_at';
COMMENT ON TYPE protected.message_view IS E'A message of a ticket.\n@not-null';

-- The customer's address: for the customer, or an agent (ub_auth.user_email).
CREATE OR REPLACE FUNCTION protected.ticket_view(t protected.tickets)
RETURNS protected.ticket_view
LANGUAGE sql
STABLE
AS $$
    SELECT ROW(t.id, t.subject, t.status, ub_auth.user_email(t.user_id, 'agent'), t.created_at,
               t.updated_at)::protected.ticket_view
$$;

CREATE OR REPLACE FUNCTION protected.message_view(m protected.messages)
RETURNS protected.message_view
LANGUAGE sql
STABLE
AS $$
    SELECT ROW(m.id, m.ticket_id, m.from_agent, m.user_id = ub_auth.user_id(), m.body,
               m.created_at)::protected.message_view
$$;

-- Exposed at POST /rpc/open_ticket
CREATE OR REPLACE FUNCTION public.open_ticket(subject text, body text)
RETURNS protected.ticket_view
LANGUAGE plpgsql
AS $$
DECLARE
    opened protected.tickets;
BEGIN
    IF ub_auth.user_id() IS NULL THEN
        RAISE EXCEPTION 'You must be logged in to open a ticket' USING ERRCODE = '42501';
    END IF;
    INSERT INTO protected.tickets (user_id, subject) VALUES (ub_auth.user_id(), open_ticket.subject)
    RETURNING * INTO opened;
    INSERT INTO protected.messages (ticket_id, user_id, body) VALUES (opened.id, ub_auth.user_id(), open_ticket.body);
    PERFORM ub_realtime.publish('agents', 'ticket_opened', jsonb_build_object('ticket_id', opened.id));
    RETURN protected.ticket_view(opened);
END;
$$;

COMMENT ON FUNCTION public.open_ticket(text, text) IS 'Opens a ticket with its first message; the agents see it at once.';

-- Exposed at POST /rpc/my_tickets
CREATE OR REPLACE FUNCTION public.my_tickets()
RETURNS SETOF protected.ticket_view
LANGUAGE sql
STABLE
AS $$
    SELECT r.* FROM protected.tickets t, LATERAL protected.ticket_view(t) r
    WHERE t.user_id = ub_auth.user_id()
    ORDER BY t.updated_at DESC
$$;

COMMENT ON FUNCTION public.my_tickets() IS 'My tickets, the last updated first.';

-- Exposed at POST /rpc/all_tickets — agents only.
CREATE OR REPLACE FUNCTION public.all_tickets()
RETURNS SETOF protected.ticket_view
LANGUAGE plpgsql
STABLE
AS $$
BEGIN
    IF NOT ub_auth.has_role('agent') THEN
        RAISE EXCEPTION 'Only the agents can see every ticket' USING ERRCODE = '42501';
    END IF;
    RETURN QUERY
        SELECT r.* FROM protected.tickets t, LATERAL protected.ticket_view(t) r
        ORDER BY t.status = 'closed', t.updated_at DESC
        LIMIT 200;
END;
$$;

COMMENT ON FUNCTION public.all_tickets() IS 'Agents: the last 200 tickets, open ones first.';

-- Exposed at POST /rpc/ticket_messages
CREATE OR REPLACE FUNCTION public.ticket_messages(ticket_id uuid)
RETURNS SETOF protected.message_view
LANGUAGE plpgsql
STABLE
AS $$
BEGIN
    -- RLS: the customer's own tickets, or any for an agent.
    IF NOT EXISTS (SELECT 1 FROM protected.tickets t WHERE t.id = ticket_messages.ticket_id) THEN
        RAISE EXCEPTION 'No ticket %', ticket_id USING ERRCODE = 'P0002';
    END IF;
    RETURN QUERY
        SELECT r.* FROM protected.messages m, LATERAL protected.message_view(m) r
        WHERE m.ticket_id = ticket_messages.ticket_id
        ORDER BY m.created_at;
END;
$$;

COMMENT ON FUNCTION public.ticket_messages(uuid) IS 'The messages of a ticket, oldest first.';

-- Exposed at POST /rpc/reply
CREATE OR REPLACE FUNCTION public.reply(ticket_id uuid, body text)
RETURNS protected.message_view
LANGUAGE plpgsql
AS $$
DECLARE
    ticket protected.tickets;
    written protected.messages;
BEGIN
    SELECT * INTO ticket FROM protected.tickets t WHERE t.id = reply.ticket_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No ticket %', ticket_id USING ERRCODE = 'P0002';
    END IF;
    IF ticket.status = 'closed' THEN
        RAISE EXCEPTION 'This ticket is closed' USING ERRCODE = 'P0001';
    END IF;
    INSERT INTO protected.messages (ticket_id, user_id, from_agent, body)
    VALUES (ticket.id, ub_auth.user_id(), ticket.user_id <> ub_auth.user_id() AND ub_auth.has_role('agent'), reply.body)
    RETURNING * INTO written;
    UPDATE protected.tickets t SET updated_at = now() WHERE t.id = ticket.id;
    PERFORM ub_realtime.publish('ticket:' || ticket.id, 'message', jsonb_build_object('message_id', written.id));
    PERFORM ub_realtime.publish('agents', 'ticket_updated', jsonb_build_object('ticket_id', ticket.id));
    RETURN protected.message_view(written);
END;
$$;

COMMENT ON FUNCTION public.reply(uuid, text) IS 'Writes on a ticket: its open pages show the message at once.';

-- Exposed at POST /rpc/close_ticket
CREATE OR REPLACE FUNCTION public.close_ticket(ticket_id uuid)
RETURNS protected.ticket_view
LANGUAGE plpgsql
AS $$
DECLARE
    closed protected.tickets;
BEGIN
    UPDATE protected.tickets t SET status = 'closed', updated_at = now()
    WHERE t.id = close_ticket.ticket_id
    RETURNING * INTO closed;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No ticket %', ticket_id USING ERRCODE = 'P0002';
    END IF;
    PERFORM ub_realtime.publish('ticket:' || closed.id, 'closed', '{}');
    PERFORM ub_realtime.publish('agents', 'ticket_updated', jsonb_build_object('ticket_id', closed.id));
    RETURN protected.ticket_view(closed);
END;
$$;

COMMENT ON FUNCTION public.close_ticket(uuid) IS 'Closes a ticket (its customer, or an agent).';
