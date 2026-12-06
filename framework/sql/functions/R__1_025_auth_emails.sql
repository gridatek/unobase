-- Authentication in SQL (docs/authentication.md): whether the current user confirmed their address, and the two
-- emails the backend sends. Their text is the framework's, unless the project defines the hook
-- private.auth_email(kind, link) (docs/authentication.md, "Email texts"), the same for both backends.
-- Runs after R__1_019_email.sql: the emails call ub_email.send().

-- True when the logged-in user confirmed their email address; false otherwise (or not logged in). For RLS policies
-- and functions, e.g. "only verified users may publish". SECURITY DEFINER: request roles can't read ub_auth.users.
CREATE OR REPLACE FUNCTION ub_auth.email_verified()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
    SELECT coalesce((SELECT u.email_verified_at IS NOT NULL FROM ub_auth.users u WHERE u.id = ub_auth.user_id()), false)
$$;

-- Sends an authentication email of the given kind ('verification' or 'password_reset'): the project's text when its
-- hook private.auth_email(kind text, link text) returns a row with a subject for that kind, else the given default.
-- The hook returns (subject text, body text, html text); html may be null (plain text only).
CREATE OR REPLACE FUNCTION ub_auth.send_auth_email(kind text, recipient text, link text, subject text, body text)
RETURNS bigint
LANGUAGE plpgsql
AS $$
DECLARE
    custom record;
BEGIN
    IF to_regprocedure('private.auth_email(text,text)') IS NOT NULL THEN
        EXECUTE 'SELECT subject, body, html FROM private.auth_email($1, $2)' INTO custom USING kind, link;
        IF custom.subject IS NOT NULL THEN
            RETURN ub_email.send(recipient, custom.subject, custom.body, custom.html);
        END IF;
    END IF;
    RETURN ub_email.send(recipient, subject, body);
END
$$;

-- Sent by the backend after signup, and on POST /auth/resend-verification: the link opens the frontend's
-- /verify-email page (UB_APP_URL). Valid 24 hours.
CREATE OR REPLACE FUNCTION ub_auth.send_verification_email(user_id uuid, recipient text, link text)
RETURNS bigint
LANGUAGE sql
AS $$
    SELECT ub_auth.send_auth_email(
        'verification',
        recipient,
        link,
        'Confirm your email address',
        format(E'Hello,\n\nPlease confirm your email address by opening this link:\n\n%s\n\n'
               'The link is valid for 24 hours. If you didn''t create an account, you can ignore this email.', link))
$$;

-- Sent by the backend on POST /auth/forgot-password: the link opens the frontend's /reset-password page
-- (UB_APP_URL). Valid 1 hour.
CREATE OR REPLACE FUNCTION ub_auth.send_password_reset_email(user_id uuid, recipient text, link text)
RETURNS bigint
LANGUAGE sql
AS $$
    SELECT ub_auth.send_auth_email(
        'password_reset',
        recipient,
        link,
        'Reset your password',
        format(E'Hello,\n\nTo choose a new password, open this link:\n\n%s\n\n'
               'The link is valid for 1 hour. If you didn''t ask for it, you can ignore this email: your password '
               'stays the same.', link))
$$;
