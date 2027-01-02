-- Sending email from SQL (docs/features/email.md): each email is a background job of kind send_email, enqueued in the same
-- transaction as the change (nothing is sent if it rolls back), sent by the backend over SMTP, and retried if the
-- mail server fails. The backend's own code sends the same way (the verification and password reset emails).

CREATE OR REPLACE FUNCTION ub.check_email_address(address text)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog
AS $$
BEGIN
    IF address IS NULL OR address !~ '^[^@\s<>",;]+@[^@\s<>",;]+$' OR length(address) > 320 THEN
        RAISE EXCEPTION 'Invalid email address: %', address USING ERRCODE = '22023';
    END IF;
END
$$;

-- Shared validation for complete messages and auth emails with optional worker template data. valid_for: how long the
-- email's link or code works; the worker doesn't send it later. urgent: before the emails that aren't.
CREATE OR REPLACE FUNCTION ub.enqueue_email(
    recipient text, subject text, body text, html text, auth jsonb DEFAULT NULL, valid_for interval DEFAULT NULL,
    urgent boolean DEFAULT false)
RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
    PERFORM ub.check_email_address(recipient);
    -- One line: a line break in a header could add other headers.
    IF subject IS NULL OR btrim(subject) = '' OR strpos(subject, chr(10)) > 0 OR strpos(subject, chr(13)) > 0 OR length(subject) > 998 THEN
        RAISE EXCEPTION 'An email subject must be one line, not empty' USING ERRCODE = '22023';
    END IF;
    IF body IS NULL THEN
        RAISE EXCEPTION 'An email needs a text body (html is optional)' USING ERRCODE = '22023';
    END IF;
    -- 12 attempts, over about 2 hours and a half: a mail server can be away longer than the default's 75 seconds.
    RETURN ub.enqueue_job('send_email', jsonb_strip_nulls(jsonb_build_object(
        'to', recipient, 'subject', subject, 'text', body, 'html', html, 'auth', auth,
        'validUntil', now() + valid_for)), max_attempts => 12, urgent => urgent);
END
$$;

-- To an address. Returns the job's id.
CREATE OR REPLACE FUNCTION ub.send_email(recipient text, subject text, body text, html text DEFAULT NULL)
RETURNS bigint
LANGUAGE sql
AS $$
    SELECT ub.enqueue_email(recipient, subject, body, html)
$$;

COMMENT ON FUNCTION ub.send_email(text, text, text, text) IS
    'Sends an email (plain text, and HTML if given) after the transaction commits: a send_email job.';

-- To a user, by id: requests can't read ub.users, so this looks the address up. SECURITY DEFINER; the job
-- still runs as the caller (ub.enqueue_job sees the request's role).
CREATE OR REPLACE FUNCTION ub.send_email_to_user(user_id uuid, subject text, body text, html text DEFAULT NULL)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
    address text;
BEGIN
    SELECT u.email INTO address FROM ub.users u WHERE u.id = send_email_to_user.user_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No such user: %', user_id USING ERRCODE = '22023';
    END IF;
    -- Made up: this user has no address of their own.
    IF address LIKE '%.placeholder.invalid' THEN
        RETURN NULL;
    END IF;
    RETURN ub.send_email(address, subject, body, html);
END
$$;

COMMENT ON FUNCTION ub.send_email_to_user(uuid, text, text, text) IS
    'Sends an email to a user, by id (see ub.send_email).';

-- One of the project's own emails (email.custom.<name> in unobase.yaml), written by the backend when it sends it: with
-- these values, in this locale (null: default-locale). SQL doesn't know the templates: a name that isn't one is the
-- job's error. Returns the job's id.
--   SELECT ub.send_template('ana@example.com', 'new-order', '{"order": 1042}');
CREATE OR REPLACE FUNCTION ub.send_template(
    recipient text, template text, template_values jsonb DEFAULT '{}', locale text DEFAULT NULL)
RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
    PERFORM ub.check_email_address(recipient);
    IF template IS NULL OR btrim(template) = '' THEN
        RAISE EXCEPTION 'An email template needs its name' USING ERRCODE = '22023';
    END IF;
    IF jsonb_typeof(template_values) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'The values of an email template must be a JSON object' USING ERRCODE = '22023';
    END IF;
    -- Keep every digit of ids and decimals before the worker parses the JSON. Other types stay as given for validation.
    SELECT template_values || coalesce(jsonb_object_agg(key, value::text), '{}')
    INTO template_values
    FROM jsonb_each(template_values)
    WHERE jsonb_typeof(value) = 'number';
    RETURN ub.enqueue_job('send_email', jsonb_strip_nulls(jsonb_build_object(
        'to', recipient, 'template', template, 'values', template_values, 'locale', locale)), max_attempts => 12);
END
$$;

COMMENT ON FUNCTION ub.send_template(text, text, jsonb, text) IS
    'Sends one of the project''s own emails (email.custom in unobase.yaml), after the transaction commits.';

-- To a user, by id, in their locale (as ub.send_email_to_user finds their address).
CREATE OR REPLACE FUNCTION ub.send_template_to_user(user_id uuid, template text, template_values jsonb DEFAULT '{}')
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
    address text;
    locale text;
BEGIN
    SELECT u.email, u.locale INTO address, locale FROM ub.users u WHERE u.id = send_template_to_user.user_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No such user: %', user_id USING ERRCODE = '22023';
    END IF;
    -- Made up: this user has no address of their own.
    IF address LIKE '%.placeholder.invalid' THEN
        RETURN NULL;
    END IF;
    RETURN ub.send_template(address, template, template_values, locale);
END
$$;

COMMENT ON FUNCTION ub.send_template_to_user(uuid, text, jsonb) IS
    'Sends one of the project''s own emails to a user, by id, in their locale (see ub.send_template).';
