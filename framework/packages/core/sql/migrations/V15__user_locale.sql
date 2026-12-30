-- A user's locale, e.g. fr or fr-CA, as the app gave it (docs/features/translations.md). Null: it never did.
ALTER TABLE ub.users ADD COLUMN locale text;
