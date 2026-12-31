ALTER TABLE ub.users ADD COLUMN locale text;

DROP FUNCTION IF EXISTS ub.send_email_login_email(text, text, text);
DROP FUNCTION IF EXISTS ub.send_account_deleted_email(text, text);
