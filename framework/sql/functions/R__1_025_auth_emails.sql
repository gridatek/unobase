-- Authentication in SQL (docs/authentication.md): whether the current user confirmed their address, and the
-- emails the backend sends. Their text is the framework's, unless the project defines the hook
-- private.auth_email(kind, link[, code]) (docs/authentication.md, "Email texts").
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
    SELECT coalesce((SELECT u.email_verified FROM ub_auth.users u WHERE u.id = ub_auth.user_id()), false)
$$;

-- Sends an authentication email of the given kind ('verification', 'password_reset', 'email_login', 'passkey_added'):
-- the project's text when its hook returns a row with a subject for that kind, else the given default. The hook is
-- private.auth_email(kind text, link text, code text) (code: the email login's code, else null), or the older
-- private.auth_email(kind text, link text). It returns (subject text, body text, html text); html may be null.
DROP FUNCTION IF EXISTS ub_auth.send_auth_email(text, text, text, text, text);
CREATE OR REPLACE FUNCTION ub_auth.send_auth_email(
    kind text, recipient text, link text, subject text, body text, code text DEFAULT NULL)
RETURNS bigint
LANGUAGE plpgsql
AS $$
DECLARE
    custom_subject text;
    custom_body text;
    custom_html text;
BEGIN
    IF to_regprocedure('private.auth_email(text,text,text)') IS NOT NULL THEN
        EXECUTE 'SELECT subject, body, html FROM private.auth_email($1, $2, $3)'
            INTO custom_subject, custom_body, custom_html USING kind, link, code;
    ELSIF to_regprocedure('private.auth_email(text,text)') IS NOT NULL THEN
        EXECUTE 'SELECT subject, body, html FROM private.auth_email($1, $2)'
            INTO custom_subject, custom_body, custom_html USING kind, link;
    END IF;
    IF custom_subject IS NOT NULL THEN
        RETURN ub_email.send(recipient, custom_subject, custom_body, custom_html);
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

-- Sent by the backend on POST /auth/email-login (docs/passwordless.md): the code to type, and a link to the frontend's
-- /email-login page (UB_APP_URL), which sends the same code. Valid 15 minutes, once.
CREATE OR REPLACE FUNCTION ub_auth.send_email_login_email(recipient text, link text, code text)
RETURNS bigint
LANGUAGE sql
AS $$
    SELECT ub_auth.send_auth_email(
        'email_login',
        recipient,
        link,
        'Your login code',
        format(E'Hello,\n\nYour login code is %s\n\nOr open this link to log in:\n\n%s\n\n'
               'The code and the link are valid for 15 minutes, once. If you didn''t ask for them, you can ignore '
               'this email.', code, link),
        code)
$$;

-- Sent by the backend when a passkey is added to an account (docs/passwordless.md): someone with a session can't add
-- one silently. link: the frontend (UB_APP_URL), where the passkeys are listed and removed.
CREATE OR REPLACE FUNCTION ub_auth.send_passkey_added_email(recipient text, link text, passkey_name text)
RETURNS bigint
LANGUAGE sql
AS $$
    SELECT ub_auth.send_auth_email(
        'passkey_added',
        recipient,
        link,
        'A passkey was added to your account',
        format(E'Hello,\n\nA passkey ("%s") was just added to your account: it can now log in without a password.\n\n'
               'If it wasn''t you, log in, remove it and change your password:\n\n%s', passkey_name, link))
$$;
