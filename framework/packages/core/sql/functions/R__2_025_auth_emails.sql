-- Authentication in SQL (docs/auth/authentication.md): whether the current user confirmed their address, and the
-- emails the backend sends. A project can supply templates on the email worker or render in ub.auth_email.
-- Runs after R__2_019_email.sql.

-- True when the logged-in user confirmed their email address; false otherwise (or not logged in). For RLS policies
-- and functions, e.g. "only verified users may publish". SECURITY DEFINER: requests can't read ub.users.
CREATE OR REPLACE FUNCTION ub.email_verified()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
    SELECT coalesce((SELECT u.email_verified FROM ub.users u WHERE u.id = ub.user_id()), false)
$$;

-- Sends an authentication email of the given kind ('verification', 'password_reset', 'email_login', 'passkey_added',
-- 'two_factor_enabled', 'two_factor_disabled', 'recovery_code_used', 'account_exists', 'password_changed',
-- 'email_change', 'email_changed', 'account_deleted'):
-- The SQL hook supplies a finished message. Otherwise keep a complete default for workers without a template. The hook is
-- ub.auth_email(kind text, link text, code text) (code: the email login's code, else null). It returns
-- (subject text, body text, html text); html may be null. details: the template's other values.
-- Nothing to the address made up for a user whose login provider gave none (docs/auth/social-login.md): null.
CREATE OR REPLACE FUNCTION ub.send_auth_email(
    kind text, recipient text, link text, subject text, body text, code text DEFAULT NULL,
    details jsonb DEFAULT '{}')
RETURNS bigint
LANGUAGE plpgsql
AS $$
DECLARE
    custom_subject text;
    custom_body text;
    custom_html text;
BEGIN
    IF recipient LIKE '%.placeholder.invalid' THEN
        RETURN NULL;
    END IF;
    IF to_regprocedure('ub.auth_email(text,text,text)') IS NOT NULL THEN
        EXECUTE 'SELECT subject, body, html FROM ub.auth_email($1, $2, $3)'
            INTO custom_subject, custom_body, custom_html USING kind, link, code;
    END IF;
    IF custom_subject IS NOT NULL THEN
        RETURN ub.send_email(recipient, custom_subject, custom_body, custom_html);
    END IF;
    RETURN ub.enqueue_email(recipient, subject, body, NULL,
        jsonb_build_object('kind', kind, 'link', link, 'code', code) || details);
END
$$;

-- Sent by the backend after signup, and on POST /auth/resend-verification: the link opens the frontend's
-- /verify-email page (frontend.url). Valid 24 hours.
CREATE OR REPLACE FUNCTION ub.send_verification_email(user_id uuid, recipient text, link text)
RETURNS bigint
LANGUAGE sql
AS $$
    SELECT ub.send_auth_email(
        'verification',
        recipient,
        link,
        'Confirm your email address',
        format(E'Hello,\n\nPlease confirm your email address by opening this link:\n\n%s\n\n'
               'The link is valid for 24 hours. If you didn''t create an account, you can ignore this email.', link))
$$;

-- Sent by the backend on POST /auth/forgot-password: the link opens the frontend's /reset-password page
-- (frontend.url). Valid 1 hour.
CREATE OR REPLACE FUNCTION ub.send_password_reset_email(user_id uuid, recipient text, link text)
RETURNS bigint
LANGUAGE sql
AS $$
    SELECT ub.send_auth_email(
        'password_reset',
        recipient,
        link,
        'Reset your password',
        format(E'Hello,\n\nTo choose a new password, open this link:\n\n%s\n\n'
               'The link is valid for 1 hour. If you didn''t ask for it, you can ignore this email: your password '
               'stays the same.', link))
$$;

-- Sent by the backend on POST /auth/email-login (docs/auth/passwordless.md): the code to type, and a link to the frontend's
-- /email-login page (frontend.url), which sends the same code. Valid 15 minutes, once.
CREATE OR REPLACE FUNCTION ub.send_email_login_email(recipient text, link text, code text)
RETURNS bigint
LANGUAGE sql
AS $$
    SELECT ub.send_auth_email(
        'email_login',
        recipient,
        link,
        'Your login code',
        format(E'Hello,\n\nYour login code is %s\n\nOr open this link to log in:\n\n%s\n\n'
               'The code and the link are valid for 15 minutes, once. If you didn''t ask for them, you can ignore '
               'this email.', code, link),
        code)
$$;

-- Sent by the backend when a passkey is added to an account (docs/auth/passwordless.md): someone with a session can't add
-- one silently. link: the frontend (frontend.url), where the passkeys are listed and removed.
CREATE OR REPLACE FUNCTION ub.send_passkey_added_email(recipient text, link text, passkey_name text)
RETURNS bigint
LANGUAGE sql
AS $$
    SELECT ub.send_auth_email(
        'passkey_added',
        recipient,
        link,
        'A passkey was added to your account',
        format(E'Hello,\n\nA passkey ("%s") was just added to your account: it can now log in without a password.\n\n'
               'If it wasn''t you, log in, remove it and change your password:\n\n%s', passkey_name, link),
        NULL, jsonb_build_object('passkeyName', passkey_name))
$$;

-- Sent by the backend when the user turns two-factor authentication on (docs/auth/two-factor.md).
CREATE OR REPLACE FUNCTION ub.send_two_factor_enabled_email(recipient text, link text)
RETURNS bigint
LANGUAGE sql
AS $$
    SELECT ub.send_auth_email(
        'two_factor_enabled',
        recipient,
        link,
        'Two-factor authentication is on',
        format(E'Hello,\n\nTwo-factor authentication is now on for your account: logging in asks for a code from your '
               'authenticator app. Keep your recovery codes somewhere safe.\n\nIf it wasn''t you, log in and check '
               'your account:\n\n%s', link))
$$;

-- Sent when two-factor authentication is turned off: by the user, or by an administrator (ub.disable_two_factor).
CREATE OR REPLACE FUNCTION ub.send_two_factor_disabled_email(recipient text, link text)
RETURNS bigint
LANGUAGE sql
AS $$
    SELECT ub.send_auth_email(
        'two_factor_disabled',
        recipient,
        link,
        'Two-factor authentication is off',
        format(E'Hello,\n\nTwo-factor authentication was just turned off for your account: logging in no longer asks '
               'for a code.\n\nIf it wasn''t you, log in, turn it on again and change your password:\n\n%s', link))
$$;

-- Sent when a recovery code is used to log in or to turn two-factor off: how many are left.
CREATE OR REPLACE FUNCTION ub.send_recovery_code_used_email(recipient text, link text, codes_left integer)
RETURNS bigint
LANGUAGE sql
AS $$
    SELECT ub.send_auth_email(
        'recovery_code_used',
        recipient,
        link,
        'A recovery code was used',
        format(E'Hello,\n\nA recovery code was just used for your account. You have %s left; you can make new ones in '
               'your account''s settings.\n\nIf it wasn''t you, log in and change your password:\n\n%s',
               codes_left, link),
        NULL, jsonb_build_object('codesLeft', codes_left))
$$;

-- Sent instead of the verification email when someone signs up with, or changes their address to, the address of an
-- account (docs/auth/account.md): the page doesn't say that it exists. link: the frontend's login page.
CREATE OR REPLACE FUNCTION ub.send_account_exists_email(recipient text, link text)
RETURNS bigint
LANGUAGE sql
AS $$
    SELECT ub.send_auth_email(
        'account_exists',
        recipient,
        link,
        'You already have an account',
        format(E'Hello,\n\nSomeone just used this email address for a new account, but you already have one. If it was '
               'you, log in, or choose a new password if you forgot yours:\n\n%s\n\nIf it wasn''t you, you can ignore '
               'this email.', link))
$$;

-- Sent when the user changes their password, or sets a first one (docs/auth/account.md).
CREATE OR REPLACE FUNCTION ub.send_password_changed_email(recipient text, link text)
RETURNS bigint
LANGUAGE sql
AS $$
    SELECT ub.send_auth_email(
        'password_changed',
        recipient,
        link,
        'Your password was changed',
        format(E'Hello,\n\nThe password of your account was just changed, and your other devices were logged out.\n\n'
               'If it wasn''t you, choose a new one now ("forgot password"):\n\n%s', link))
$$;

-- Sent to the new address when the user changes theirs (docs/auth/account.md): the link opens the frontend's
-- /verify-email page (frontend.url), and changes it. Valid 24 hours.
CREATE OR REPLACE FUNCTION ub.send_email_change_email(recipient text, link text)
RETURNS bigint
LANGUAGE sql
AS $$
    SELECT ub.send_auth_email(
        'email_change',
        recipient,
        link,
        'Confirm your new email address',
        format(E'Hello,\n\nTo use this address for your account, open this link:\n\n%s\n\n'
               'The link is valid for 24 hours. If you didn''t ask for it, you can ignore this email.', link))
$$;

-- Sent to the old address once it was changed.
CREATE OR REPLACE FUNCTION ub.send_email_changed_email(recipient text, link text, new_email text)
RETURNS bigint
LANGUAGE sql
AS $$
    SELECT ub.send_auth_email(
        'email_changed',
        recipient,
        link,
        'Your email address was changed',
        format(E'Hello,\n\nThe email address of your account is now %s: this one no longer logs in.\n\n'
               'If it wasn''t you, contact us:\n\n%s', new_email, link),
        NULL, jsonb_build_object('newEmail', new_email))
$$;

-- Sent once the user deleted their account (docs/auth/account.md).
CREATE OR REPLACE FUNCTION ub.send_account_deleted_email(recipient text, link text)
RETURNS bigint
LANGUAGE sql
AS $$
    SELECT ub.send_auth_email(
        'account_deleted',
        recipient,
        link,
        'Your account was deleted',
        format(E'Hello,\n\nYour account and its data were deleted, as you asked.\n\n%s', link))
$$;

-- Turns a user's two-factor authentication off, for a lost phone without recovery codes (docs/auth/two-factor.md). From
-- SQL only, like ub.grant_role; the user is told by email. link: the frontend, for the email.
--   SELECT ub.disable_two_factor(id, 'https://app.example.com') FROM ub.users WHERE email = 'me@example.com';
CREATE OR REPLACE FUNCTION ub.disable_two_factor(user_id uuid, link text)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
    address text;
BEGIN
    DELETE FROM ub.two_factors t WHERE t.user_id = disable_two_factor.user_id;
    UPDATE ub.users u SET two_factor_enabled = false, updated_at = now()
    WHERE u.id = disable_two_factor.user_id AND u.two_factor_enabled
    RETURNING u.email INTO address;
    IF address IS NOT NULL THEN
        PERFORM ub.send_two_factor_disabled_email(address, link);
    END IF;
END
$$;
