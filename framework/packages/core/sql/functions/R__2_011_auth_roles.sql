-- App roles in SQL (docs/auth/authentication.md, "Roles"): check them in functions and policies, give them from SQL.
-- They are Better Auth's: ub.user.role, the names separated by commas.
-- In external mode (docs/auth/external-auth.md), the roles come from the request's access token instead: the backend sets
-- app.roles (a JSON array) for the transaction, and ub.user.role is not used.
-- On a login server (docs/auth/login-server.md), a role can be given in one of its apps (app: its client id): in
-- ub.user_roles, carried by that app's tokens only. This app's own roles never leave it.

-- True when the logged-in user has this role; false otherwise (or not logged in). For RLS policies and conditions; to
-- refuse everyone else, ub.require_role.
-- SECURITY DEFINER: requests can't read ub.user.
CREATE OR REPLACE FUNCTION ub.has_role(role_name text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
    SELECT CASE
        WHEN coalesce(current_setting('app.roles', true), '') <> ''
            THEN current_setting('app.roles')::jsonb ? role_name
        ELSE EXISTS (SELECT 1 FROM ub.user u
                     WHERE u.id = ub.user_id() AND role_name = ANY (string_to_array(u.role, ',')))
    END
$$;

-- Refuses a caller without this role: the error of requireRole in the backend's code, 403 forbidden. Outside a request
-- too: the backend's own account has no roles. First in a function, whoever calls it:
--   PERFORM ub.require_role('admin');  (LANGUAGE sql: SELECT)
-- A statement of its own, never in a WITH: PostgreSQL doesn't run one that nothing reads.
CREATE OR REPLACE FUNCTION ub.require_role(role_name text)
RETURNS void
LANGUAGE plpgsql
STABLE
AS $$
BEGIN
    -- IS NOT TRUE: a null role_name is refused too.
    IF ub.has_role(role_name) IS NOT TRUE THEN
        RAISE EXCEPTION 'This needs the % role', role_name USING ERRCODE = '42501';
    END IF;
END;
$$;

-- The logged-in user's roles, sorted (empty when not logged in).
CREATE OR REPLACE FUNCTION ub.roles()
RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
    SELECT CASE
        WHEN coalesce(current_setting('app.roles', true), '') <> ''
            THEN ARRAY(SELECT jsonb_array_elements_text(current_setting('app.roles')::jsonb) ORDER BY 1)
        ELSE coalesce((SELECT string_to_array(u.role, ',') FROM ub.user u WHERE u.id = ub.user_id()), '{}')
    END
$$;

-- Raises for a user of external mode (docs/auth/external-auth.md): a copy of a login server's account, whose roles come
-- from its tokens. Used by grant_role and revoke_role.
CREATE OR REPLACE FUNCTION ub.assert_local_roles(user_id uuid)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM ub.account a
               WHERE a."userId" = assert_local_roles.user_id AND a."providerId" = 'external') THEN
        RAISE EXCEPTION 'This user''s roles come from the login server (docs/auth/external-auth.md): change them there'
            USING ERRCODE = '22023';
    END IF;
END;
$$;

-- Raises when app (a client id of ub.register_client) isn't one of this login server's apps.
CREATE OR REPLACE FUNCTION ub.assert_app(app text)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    IF app IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ub."oauthClient" c WHERE c."clientId" = assert_app.app) THEN
        RAISE EXCEPTION 'No app % (register it with ub.register_client, docs/auth/login-server.md)', app
            USING ERRCODE = 'P0002';
    END IF;
END;
$$;

-- Raises for a user who isn't there, or a name that is no role's.
CREATE OR REPLACE FUNCTION ub.assert_role(user_id uuid, role_name text)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    IF (role_name ~ '^[a-z][a-z0-9_]{0,62}$') IS NOT TRUE THEN
        RAISE EXCEPTION 'A role is a lowercase word (letters, digits, _), not "%"', role_name USING ERRCODE = '22023';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM ub.user u WHERE u.id = assert_role.user_id) THEN
        RAISE EXCEPTION 'No user %', user_id USING ERRCODE = 'P0002';
    END IF;
END;
$$;

-- Gives a role to a user (nothing if they have it). From SQL only: a seed, a migration, psql, or a SECURITY DEFINER
-- function of the project that checks who may call it. Requests can't run it: they can't write
-- ub.user (and /rpc exposes only the fn schema). An admin can, by Better Auth's endpoints (docs/features/admin.md).
--   SELECT ub.grant_role(id, 'admin') FROM ub.user WHERE email = 'me@example.com';
-- On a login server, app gives the role in one of its apps only (docs/auth/login-server.md):
--   SELECT ub.grant_role(id, 'admin', 'shop') FROM ub.user WHERE email = 'me@example.com';
-- Not for the users of external mode: their roles come from the login server.
CREATE OR REPLACE FUNCTION ub.grant_role(user_id uuid, role_name text, app text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM ub.assert_role(grant_role.user_id, role_name);
    PERFORM ub.assert_local_roles(grant_role.user_id);
    PERFORM ub.assert_app(grant_role.app);
    IF grant_role.app IS NULL THEN
        -- Sorted, each once.
        UPDATE ub.user u
        SET role = array_to_string(ARRAY(SELECT DISTINCT r COLLATE "C" FROM unnest(string_to_array(u.role, ',') || role_name) r
                                         ORDER BY 1), ','),
            "updatedAt" = now()
        WHERE u.id = grant_role.user_id AND role_name <> ALL (string_to_array(coalesce(u.role, ''), ','));
    ELSE
        INSERT INTO ub.user_roles (user_id, role, app) VALUES (grant_role.user_id, role_name, grant_role.app)
        ON CONFLICT DO NOTHING;
    END IF;
END;
$$;

-- Takes a role away from a user (nothing if they don't have it): in this app, or in one app of a login server. Like
-- ub.grant_role, from SQL only.
CREATE OR REPLACE FUNCTION ub.revoke_role(user_id uuid, role_name text, app text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM ub.assert_role(revoke_role.user_id, role_name);
    PERFORM ub.assert_local_roles(revoke_role.user_id);
    PERFORM ub.assert_app(revoke_role.app);
    IF revoke_role.app IS NULL THEN
        UPDATE ub.user u
        SET role = array_to_string(array_remove(string_to_array(u.role, ','), role_name), ','), "updatedAt" = now()
        WHERE u.id = revoke_role.user_id AND role_name = ANY (string_to_array(u.role, ','));
    ELSE
        DELETE FROM ub.user_roles r
        WHERE r.user_id = revoke_role.user_id AND r.role = role_name AND r.app = revoke_role.app;
    END IF;
END;
$$;
