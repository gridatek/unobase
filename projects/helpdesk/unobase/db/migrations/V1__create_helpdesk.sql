-- The helpdesk's tickets and their messages. Its users are copies of the company's accounts (external mode,
-- docs/external-auth.md): the login server is projects/accounts. Its agents have the agent role, given there.

CREATE TABLE protected.tickets (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid        NOT NULL REFERENCES ub_auth.users (id) ON DELETE CASCADE,
    subject    text        NOT NULL CHECK (length(trim(subject)) BETWEEN 1 AND 200),
    status     text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX tickets_user_id_idx ON protected.tickets (user_id);

CREATE TABLE protected.messages (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_id  uuid        NOT NULL REFERENCES protected.tickets (id) ON DELETE CASCADE,
    user_id    uuid        NOT NULL REFERENCES ub_auth.users (id) ON DELETE CASCADE,
    -- Written by an agent, on someone else's ticket.
    from_agent boolean     NOT NULL DEFAULT false,
    body       text        NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 5000),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX messages_ticket_id_idx ON protected.messages (ticket_id, created_at);

-- What the functions answer: a ticket with its customer's address (for the customer and the agents), a message.
CREATE TYPE protected.ticket_row AS (
    id             uuid,
    subject        text,
    status         text,
    customer_email text,
    created_at     timestamptz,
    updated_at     timestamptz
);

CREATE TYPE protected.message_row AS (
    id         uuid,
    ticket_id  uuid,
    from_agent boolean,
    mine       boolean,
    body       text,
    created_at timestamptz
);
