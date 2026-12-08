-- A customer sees and writes on their own tickets; the agents on every ticket.

ALTER TABLE protected.tickets ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS own_tickets ON protected.tickets;
DROP POLICY IF EXISTS tickets_agent ON protected.tickets;

CREATE POLICY own_tickets ON protected.tickets
    USING (user_id = ub_auth.user_id())
    WITH CHECK (user_id = ub_auth.user_id());
CREATE POLICY tickets_agent ON protected.tickets
    USING (ub_auth.has_role('agent'))
    WITH CHECK (ub_auth.has_role('agent'));

ALTER TABLE protected.messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ticket_messages ON protected.messages;
DROP POLICY IF EXISTS write_messages ON protected.messages;

-- The messages of a ticket I can see (the ticket's own policies apply inside).
CREATE POLICY ticket_messages ON protected.messages FOR SELECT
    USING (EXISTS (SELECT 1 FROM protected.tickets t WHERE t.id = ticket_id));
CREATE POLICY write_messages ON protected.messages FOR INSERT
    WITH CHECK (user_id = ub_auth.user_id() AND EXISTS (SELECT 1 FROM protected.tickets t WHERE t.id = ticket_id));
