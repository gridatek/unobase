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
-- 'provider_linked', 'two_factor_enabled', 'two_factor_disabled', 'recovery_code_used', 'account_exists',
-- 'password_changed', 'email_change', 'account_deleted'):
-- The SQL hook supplies a finished message. Otherwise keep a complete default for workers without a template. The hook is
-- ub.auth_email(kind text, link text, details jsonb). It returns (subject text, body text, html text); html may be null.
-- A mistake in it (an error, no body) is a warning in the backend's log, and the default is sent: what the email tells
-- of is done already.
-- details: the template's other values (code, passkeyName, providerName, codesLeft, newEmail); the hook gets the address in
-- "to" too. "locale" is the user's, found by their address unless given (docs/features/translations.md). "app": in the emails
-- a user asks for, the frontend they ask from, by its name (docs/features/email.md); it may have its own template. Always
-- given, null for none: with a default, a call without it would match these functions' former version too, which a backend
-- being replaced still calls.
-- valid_for: how long the link or the code works.
-- Urgent: someone waits for it, before a newsletter's thousands.
-- Nothing to the address made up for a user whose login provider gave none (docs/auth/social-login.md): null.
CREATE OR REPLACE FUNCTION ub.send_auth_email(
    kind text, recipient text, link text, subject text, body text, details jsonb DEFAULT '{}',
    valid_for interval DEFAULT NULL)
RETURNS bigint
LANGUAGE plpgsql
AS $$
DECLARE
    custom_subject text;
    custom_body text;
    custom_html text;
    locale text := details ->> 'locale';
BEGIN
    IF recipient LIKE '%.placeholder.invalid' THEN
        RETURN NULL;
    END IF;
    -- Outside a request: requests can't read ub.users, and the templates are for the backend's own emails.
    IF locale IS NULL AND current_setting('role') = 'none' THEN
        SELECT u.locale INTO locale FROM ub.users u WHERE u.email = recipient;
    END IF;
    details := details || jsonb_build_object('locale', locale);
    IF to_regprocedure('ub.auth_email(text,text,jsonb)') IS NOT NULL THEN
        BEGIN
            EXECUTE 'SELECT subject, body, html FROM ub.auth_email($1, $2, $3)'
                INTO custom_subject, custom_body, custom_html
                USING kind, link, details || jsonb_build_object('to', recipient);
            IF custom_subject IS NOT NULL THEN
                RETURN ub.enqueue_email(recipient, custom_subject, custom_body, custom_html, valid_for => valid_for, urgent => true);
            END IF;
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'ub.auth_email failed for %, so the default text is sent: %', kind, SQLERRM;
        END;
    END IF;
    RETURN ub.enqueue_email(recipient, subject, body, NULL,
        jsonb_build_object('kind', kind, 'link', link) || details, valid_for, urgent => true);
END
$$;

-- Sent by the backend after signup, to an account's new address, and when the user asks for another one: the link
-- confirms the address, then goes to the frontend. Valid 24 hours. The text fits a new address too.
CREATE OR REPLACE FUNCTION ub.send_verification_email(user_id uuid, recipient text, link text, app text)
RETURNS bigint
LANGUAGE sql
AS $$
    SELECT ub.send_auth_email(
        'verification',
        recipient,
        link,
        'Confirm your email address',
        format(E'Hello,\n\nPlease confirm your email address by opening this link:\n\n%s\n\n'
               'The link is valid for 24 hours. If you didn''t ask for it, you can ignore this email.', link),
        -- By the user: a new address isn't theirs yet.
        jsonb_build_object('locale', ub.user_locale(user_id), 'app', app), '24 hours')
$$;

-- Sent by the backend to a user who forgot their password: the link opens the frontend's /reset-password page.
-- Valid 1 hour.
CREATE OR REPLACE FUNCTION ub.send_password_reset_email(user_id uuid, recipient text, link text, app text)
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
               'stays the same.', link),
        jsonb_build_object('app', app), '1 hour')
$$;

-- Sent by the backend for an email login (docs/auth/passwordless.md): the code to type, and a link to the frontend's
-- /email-login page, which sends the same code. Valid 15 minutes, once. locale: for an address without an
-- account, the browser's.
CREATE OR REPLACE FUNCTION ub.send_email_login_email(
    recipient text, link text, code text, locale text, app text)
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
        jsonb_build_object('code', code, 'locale', locale, 'app', app), '15 minutes')
$$;

-- Sent by the backend when a passkey is added to an account (docs/auth/passwordless.md): someone with a session can't add
-- one silently. link: the frontend, where the passkeys are listed and removed.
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
        jsonb_build_object('passkeyName', passkey_name))
$$;

-- Sent by the backend when a login provider is linked to an account (docs/auth/social-login.md), by a login or from the
-- settings. link: the frontend, where the ways to log in are listed and removed.
CREATE OR REPLACE FUNCTION ub.send_provider_linked_email(recipient text, link text, provider_name text)
RETURNS bigint
LANGUAGE sql
AS $$
    SELECT ub.send_auth_email(
        'provider_linked',
        recipient,
        link,
        'A login provider was linked to your account',
        format(E'Hello,\n\nYour account can now log in with %s.\n\n'
               'If it wasn''t you, log in, remove it and change your password:\n\n%s', provider_name, link),
        jsonb_build_object('providerName', provider_name))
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

-- Sent when a recovery code is used to log in: how many are left.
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
        jsonb_build_object('codesLeft', codes_left))
$$;

-- Sent instead of the verification email when someone signs up with the address of an account, and the backend requires
-- confirmed addresses (docs/auth/authentication.md): the page doesn't say that it exists. link: the frontend's login page.
CREATE OR REPLACE FUNCTION ub.send_account_exists_email(recipient text, link text, app text)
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
               'this email.', link),
        jsonb_build_object('app', app))
$$;

-- Sent when the user changes their password, or sets a first one (docs/auth/account.md), or an admin sets it
-- (docs/features/admin.md).
CREATE OR REPLACE FUNCTION ub.send_password_changed_email(recipient text, link text)
RETURNS bigint
LANGUAGE sql
AS $$
    SELECT ub.send_auth_email(
        'password_changed',
        recipient,
        link,
        'Your password was changed',
        format(E'Hello,\n\nThe password of your account was just changed.\n\n'
               'If it wasn''t you, choose a new one now ("forgot password"):\n\n%s', link))
$$;

-- Sent to the user's address when they ask for another (docs/auth/account.md): the link allows it, then the new address gets
-- a verification email. Valid 24 hours.
CREATE OR REPLACE FUNCTION ub.send_email_change_email(recipient text, link text, new_email text, app text)
RETURNS bigint
LANGUAGE sql
AS $$
    SELECT ub.send_auth_email(
        'email_change',
        recipient,
        link,
        'Change your email address',
        format(E'Hello,\n\nTo change the email address of your account to %s, open this link:\n\n%s\n\nThen confirm the new '
               'address with the email we send there. The link is valid for 24 hours. If you didn''t ask for it, change '
               'your password: someone is logged in to your account.', new_email, link),
        jsonb_build_object('newEmail', new_email, 'app', app), '24 hours')
$$;

-- Sent once the user deleted their account (docs/auth/account.md), or an admin did (docs/features/admin.md). locale: the
-- user's, who is no longer in ub.users.
CREATE OR REPLACE FUNCTION ub.send_account_deleted_email(recipient text, link text, locale text DEFAULT NULL)
RETURNS bigint
LANGUAGE sql
AS $$
    SELECT ub.send_auth_email(
        'account_deleted',
        recipient,
        link,
        'Your account was deleted',
        format(E'Hello,\n\nYour account and its data were deleted.\n\n%s', link),
        jsonb_build_object('locale', locale))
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
