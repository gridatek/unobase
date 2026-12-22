CREATE TABLE ub.user_roles (
    user_id uuid NOT NULL REFERENCES ub.users (id) ON DELETE CASCADE,
    role text NOT NULL CHECK (role ~ '^[a-z][a-z0-9_]{0,62}$'),
    app text REFERENCES ub.oauth_clients (client_id) ON DELETE CASCADE ON UPDATE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE NULLS NOT DISTINCT (user_id, role, app)
);
