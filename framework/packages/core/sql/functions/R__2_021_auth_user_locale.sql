-- A user's locale (docs/features/translations.md), to write to them in their language: 'fr', 'fr-CA', as the app gave it at
-- signup or later. Null: it never did, or there is no such user. Any user's, for a function that tells someone else than the
-- caller. SECURITY DEFINER: requests can't read ub.users.
CREATE OR REPLACE FUNCTION ub.user_locale(user_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
    SELECT u.locale FROM ub.users u WHERE u.id = user_locale.user_id
$$;

COMMENT ON FUNCTION ub.user_locale(uuid) IS 'A user''s locale, e.g. fr or fr-CA, as the app gave it; null when it never did.';
