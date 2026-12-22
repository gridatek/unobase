-- Tickets: a customer opens one, the agents answer. Each new message is an event on the ticket's channel (the
-- open pages re-read it, docs/features/realtime.md); typing and who is there go through the ticket's live channel, from the
-- browsers, without SQL.

-- What the functions answer: never null, but the customer's address (docs/database/openapi.md, "Hints").
COMMENT ON TYPE public.ticket IS E'A ticket.\n@not-null id, subject, status, created_at, updated_at';
COMMENT ON TYPE public.message IS E'A message of a ticket.\n@not-null';

-- The customer's address: for the customer, or an agent (ub.user_email).
CREATE OR REPLACE FUNCTION public.ticket(t public.tickets)
RETURNS public.ticket
LANGUAGE sql
STABLE
AS $$
    SELECT ROW(t.id, t.subject, t.status, ub.user_email(t.user_id, 'agent'), t.created_at,
               t.updated_at)::public.ticket
$$;

CREATE OR REPLACE FUNCTION public.message(m public.messages)
RETURNS public.message
LANGUAGE sql
STABLE
AS $$
    SELECT ROW(m.id, m.ticket_id, m.from_agent, m.user_id = ub.user_id(), m.body,
               m.created_at)::public.message
$$;

-- Exposed at POST /rpc/open_ticket
CREATE OR REPLACE FUNCTION fn.open_ticket(subject text, body text)
RETURNS public.ticket
LANGUAGE plpgsql
AS $$
DECLARE
    opened public.tickets;
BEGIN
    INSERT INTO public.tickets (user_id, subject) VALUES (ub.user_id(), open_ticket.subject)
    RETURNING * INTO opened;
    INSERT INTO public.messages (ticket_id, user_id, body) VALUES (opened.id, ub.user_id(), open_ticket.body);
    PERFORM ub.publish('agents', 'ticket_opened', jsonb_build_object('ticket_id', opened.id));
    RETURN public.ticket(opened);
END;
$$;

COMMENT ON FUNCTION fn.open_ticket(text, text) IS 'Opens a ticket with its first message; the agents see it at once.';

-- Exposed at POST /rpc/my_tickets
CREATE OR REPLACE FUNCTION fn.my_tickets()
RETURNS SETOF public.ticket
LANGUAGE sql
STABLE
AS $$
    SELECT r.* FROM public.tickets t, LATERAL public.ticket(t) r
    WHERE t.user_id = ub.user_id()
    ORDER BY t.updated_at DESC
$$;

COMMENT ON FUNCTION fn.my_tickets() IS 'My tickets, the last updated first.';

-- Exposed at POST /rpc/all_tickets — agents only.
CREATE OR REPLACE FUNCTION fn.all_tickets()
RETURNS SETOF public.ticket
LANGUAGE plpgsql
STABLE
AS $$
BEGIN
    IF NOT ub.has_role('agent') THEN
        RAISE EXCEPTION 'Only the agents can see every ticket' USING ERRCODE = '42501';
    END IF;
    RETURN QUERY
        SELECT r.* FROM public.tickets t, LATERAL public.ticket(t) r
        ORDER BY t.status = 'closed', t.updated_at DESC
        LIMIT 200;
END;
$$;

COMMENT ON FUNCTION fn.all_tickets() IS 'Agents: the last 200 tickets, open ones first.';

-- Exposed at POST /rpc/ticket_messages
CREATE OR REPLACE FUNCTION fn.ticket_messages(ticket_id uuid)
RETURNS SETOF public.message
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
        SELECT r.* FROM public.messages m, LATERAL public.message(m) r
        WHERE m.ticket_id = ticket_messages.ticket_id
        ORDER BY m.created_at;
END;
$$;

COMMENT ON FUNCTION fn.ticket_messages(uuid) IS 'The messages of a ticket, oldest first.';

-- Exposed at POST /rpc/reply
CREATE OR REPLACE FUNCTION fn.reply(ticket_id uuid, body text)
RETURNS public.message
LANGUAGE plpgsql
AS $$
DECLARE
    ticket public.tickets;
    written public.messages;
BEGIN
    SELECT * INTO ticket FROM public.tickets t
    WHERE t.id = reply.ticket_id AND (t.user_id = ub.user_id() OR ub.has_role('agent'));
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No ticket %', ticket_id USING ERRCODE = 'P0002';
    END IF;
    IF ticket.status = 'closed' THEN
        RAISE EXCEPTION 'This ticket is closed' USING ERRCODE = 'P0001';
    END IF;
    INSERT INTO public.messages (ticket_id, user_id, from_agent, body)
    VALUES (ticket.id, ub.user_id(), ticket.user_id <> ub.user_id() AND ub.has_role('agent'), reply.body)
    RETURNING * INTO written;
    UPDATE public.tickets t SET updated_at = now() WHERE t.id = ticket.id;
    PERFORM ub.publish('ticket:' || ticket.id, 'message', jsonb_build_object('message_id', written.id));
    PERFORM ub.publish('agents', 'ticket_updated', jsonb_build_object('ticket_id', ticket.id));
    RETURN public.message(written);
END;
$$;

COMMENT ON FUNCTION fn.reply(uuid, text) IS 'Writes on a ticket: its open pages show the message at once.';

-- Exposed at POST /rpc/close_ticket
CREATE OR REPLACE FUNCTION fn.close_ticket(ticket_id uuid)
RETURNS public.ticket
LANGUAGE plpgsql
AS $$
DECLARE
    closed public.tickets;
BEGIN
    UPDATE public.tickets t SET status = 'closed', updated_at = now()
    WHERE t.id = close_ticket.ticket_id AND (t.user_id = ub.user_id() OR ub.has_role('agent'))
    RETURNING * INTO closed;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No ticket %', ticket_id USING ERRCODE = 'P0002';
    END IF;
    PERFORM ub.publish('ticket:' || closed.id, 'closed', '{}');
    PERFORM ub.publish('agents', 'ticket_updated', jsonb_build_object('ticket_id', closed.id));
    RETURN public.ticket(closed);
END;
$$;

COMMENT ON FUNCTION fn.close_ticket(uuid) IS 'Closes a ticket (its customer, or an agent).';
