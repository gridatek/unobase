-- Whether someone may have an account: the backend asks before making one (docs/auth/authentication.md, "Who may sign up").
-- The project's rule is its ub.may_sign_up(email text); without one, anyone may. Only true lets in.
CREATE OR REPLACE FUNCTION ub.signup_allowed(email text)
RETURNS boolean
LANGUAGE plpgsql
AS $$
DECLARE
    allowed boolean := true;
BEGIN
    IF to_regprocedure('ub.may_sign_up(text)') IS NOT NULL THEN
        EXECUTE 'SELECT ub.may_sign_up($1)' INTO allowed USING email;
    END IF;
    RETURN coalesce(allowed, false);
END
$$;
