CREATE TABLE public.tickets (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid        NOT NULL REFERENCES ub.users (id) ON DELETE CASCADE,
    subject    text        NOT NULL CHECK (length(trim(subject)) BETWEEN 1 AND 200),
    status     text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX tickets_user_id_idx ON public.tickets (user_id);

CREATE TABLE public.messages (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_id  uuid        NOT NULL REFERENCES public.tickets (id) ON DELETE CASCADE,
    user_id    uuid        NOT NULL REFERENCES ub.users (id) ON DELETE CASCADE,
    from_agent boolean     NOT NULL DEFAULT false,
    body       text        NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 5000),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX messages_ticket_id_idx ON public.messages (ticket_id, created_at);

CREATE TYPE public.ticket AS (
    id             uuid,
    subject        text,
    status         text,
    customer_email text,
    created_at     timestamptz,
    updated_at     timestamptz
);

CREATE TYPE public.message AS (
    id         uuid,
    ticket_id  uuid,
    from_agent boolean,
    mine       boolean,
    body       text,
    created_at timestamptz
);

ALTER TABLE public.tickets ENABLE ROW LEVEL SECURITY;

CREATE POLICY own_tickets ON public.tickets
    USING (user_id = ub.user_id())
    WITH CHECK (user_id = ub.user_id());
CREATE POLICY tickets_agent ON public.tickets
    USING (ub.has_role('agent'))
    WITH CHECK (ub.has_role('agent'));

ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;

CREATE POLICY ticket_messages ON public.messages FOR SELECT
    USING (EXISTS (SELECT 1 FROM public.tickets t WHERE t.id = ticket_id));
CREATE POLICY write_messages ON public.messages FOR INSERT
    WITH CHECK (user_id = ub.user_id() AND EXISTS (SELECT 1 FROM public.tickets t WHERE t.id = ticket_id));
