-- App roles (docs/authentication.md, "Roles"), e.g. admin: given to users from SQL, checked with ub_auth.has_role() in
-- functions and policies. They are not PostgreSQL roles: requests still run as anon or authenticated.
-- `app`: on a login server (docs/login-server.md), a role in one of its apps (its client id), carried by that app's
-- tokens; null for a role in this app itself.
CREATE TABLE ub_auth.user_roles (
    user_id uuid NOT NULL REFERENCES ub_auth.users (id) ON DELETE CASCADE,
    role text NOT NULL CHECK (role ~ '^[a-z][a-z0-9_]{0,62}$'),
    app text REFERENCES ub_auth.oauth_clients (client_id) ON DELETE CASCADE ON UPDATE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE NULLS NOT DISTINCT (user_id, role, app)
);
