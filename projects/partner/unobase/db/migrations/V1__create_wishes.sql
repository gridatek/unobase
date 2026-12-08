-- The partner's own data: each user's wishlist. Its users are copies of the company's accounts (external mode,
-- docs/external-auth.md), made at their first login, once they allowed the partner on the company's consent page.

CREATE TABLE protected.wishes (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid        NOT NULL REFERENCES ub_auth.users (id) ON DELETE CASCADE,
    wish       text        NOT NULL CHECK (length(trim(wish)) BETWEEN 1 AND 200),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX wishes_user_id_idx ON protected.wishes (user_id, created_at);
