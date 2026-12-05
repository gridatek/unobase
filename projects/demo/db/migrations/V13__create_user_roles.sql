-- App roles (docs/authentication.md, "Roles"), e.g. admin: given to users from SQL, checked with ub_auth.has_role() in
-- functions and policies. They are not PostgreSQL roles: requests still run as anon or authenticated.
CREATE TABLE ub_auth.user_roles (
    user_id uuid NOT NULL REFERENCES ub_auth.users (id) ON DELETE CASCADE,
    role text NOT NULL CHECK (role ~ '^[a-z][a-z0-9_]{0,62}$'),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, role)
);
