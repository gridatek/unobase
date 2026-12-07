-- A customer sees and writes on their own tickets; the agents on every ticket.

ALTER TABLE private.tickets ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS own_tickets ON private.tickets;
DROP POLICY IF EXISTS tickets_agent ON private.tickets;

CREATE POLICY own_tickets ON private.tickets
    USING (user_id = ub_auth.user_id())
    WITH CHECK (user_id = ub_auth.user_id());
CREATE POLICY tickets_agent ON private.tickets
    USING (ub_auth.has_role('agent'))
    WITH CHECK (ub_auth.has_role('agent'));

ALTER TABLE private.messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ticket_messages ON private.messages;
DROP POLICY IF EXISTS write_messages ON private.messages;

-- The messages of a ticket I can see (the ticket's own policies apply inside).
CREATE POLICY ticket_messages ON private.messages FOR SELECT
    USING (EXISTS (SELECT 1 FROM private.tickets t WHERE t.id = ticket_id));
CREATE POLICY write_messages ON private.messages FOR INSERT
    WITH CHECK (user_id = ub_auth.user_id() AND EXISTS (SELECT 1 FROM private.tickets t WHERE t.id = ticket_id));
