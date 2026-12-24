CREATE TABLE ub.user_roles (
    user_id uuid NOT NULL REFERENCES ub.user (id) ON DELETE CASCADE,
    role text NOT NULL CHECK (role ~ '^[a-z][a-z0-9_]{0,62}$'),
    app text NOT NULL REFERENCES ub."oauthClient" ("clientId") ON DELETE CASCADE ON UPDATE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, app, role)
);
