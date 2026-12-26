-- App roles in SQL (docs/auth/authentication.md, "Roles"): check them in functions and policies, give them from SQL.
-- They are Better Auth's: ub.users.role, the names separated by commas.
-- In external mode with auth.external.roles-claim (docs/auth/external-auth.md), the roles come from the request's access
-- token instead: the backend sets app.roles (a JSON array) for the transaction, and ub.users.role is not used.

-- True when the logged-in user has this role; false otherwise (or not logged in). For RLS policies and conditions; to
-- refuse everyone else, ub.has_role_or_throw.
-- SECURITY DEFINER: requests can't read ub.users.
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
        ELSE EXISTS (SELECT 1 FROM ub.users u
                     WHERE u.id = ub.user_id() AND role_name = ANY (string_to_array(u.role, ',')))
    END
$$;

-- Refuses a caller without this role: the error of hasRoleOrThrow in the backend's code, 403 forbidden. Outside a request
-- too: the backend's own account has no roles. First in a function, whoever calls it:
--   PERFORM ub.has_role_or_throw('admin');  (LANGUAGE sql: SELECT)
-- A statement of its own, never in a WITH: PostgreSQL doesn't run one that nothing reads.
CREATE OR REPLACE FUNCTION ub.has_role_or_throw(role_name text)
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
        ELSE coalesce((SELECT string_to_array(u.role, ',') FROM ub.users u WHERE u.id = ub.user_id()), '{}')
    END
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
    IF NOT EXISTS (SELECT 1 FROM ub.users u WHERE u.id = assert_role.user_id) THEN
        RAISE EXCEPTION 'No user %', user_id USING ERRCODE = 'P0002';
    END IF;
END;
$$;

-- Gives a role to a user (nothing if they have it). From SQL only: a seed, a migration, psql, or a SECURITY DEFINER
-- function of the project that checks who may call it. Requests can't run it: they can't write
-- ub.users (and /api/rpc exposes only the fn schema). An admin can, by Better Auth's endpoints (docs/features/admin.md).
--   SELECT ub.grant_role(id, 'admin') FROM ub.users WHERE email = 'me@example.com';
CREATE OR REPLACE FUNCTION ub.grant_role(user_id uuid, role_name text)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM ub.assert_role(grant_role.user_id, role_name);
    -- Sorted, each once.
    UPDATE ub.users u
    SET role = array_to_string(ARRAY(SELECT DISTINCT r COLLATE "C" FROM unnest(string_to_array(u.role, ',') || role_name) r
                                     ORDER BY 1), ','),
        updated_at = now()
    WHERE u.id = grant_role.user_id AND role_name <> ALL (string_to_array(coalesce(u.role, ''), ','));
END;
$$;

-- Whether this user is the only admin left: without them, nobody could give the role but from SQL. A banned admin doesn't
-- count. The backend then refuses to take the role away, or to delete the account.
CREATE OR REPLACE FUNCTION ub.is_last_admin(user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
    SELECT EXISTS (SELECT 1 FROM ub.users u
                   WHERE u.id = is_last_admin.user_id AND 'admin' = ANY (string_to_array(u.role, ',')))
       AND NOT EXISTS (SELECT 1 FROM ub.users u
                       WHERE u.id <> is_last_admin.user_id AND 'admin' = ANY (string_to_array(u.role, ','))
                         AND NOT coalesce(u.banned AND coalesce(u.ban_expires > now(), true), false))
$$;

-- Takes a role away from a user (nothing if they don't have it). Like ub.grant_role, from SQL only.
CREATE OR REPLACE FUNCTION ub.revoke_role(user_id uuid, role_name text)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM ub.assert_role(revoke_role.user_id, role_name);
    UPDATE ub.users u
    SET role = array_to_string(array_remove(string_to_array(u.role, ','), role_name), ','), updated_at = now()
    WHERE u.id = revoke_role.user_id AND role_name = ANY (string_to_array(u.role, ','));
END;
$$;
