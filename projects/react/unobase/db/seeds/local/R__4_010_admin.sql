-- Local only (UB_ENV=local): an admin account, for Better Auth UI's admin page (/admin/users), used by the
-- E2E tests. Log in as admin@react.localhost with the password correct-horse-battery. Never in staging or production.
INSERT INTO ub.users (email, email_verified)
VALUES ('admin@react.localhost', true)
ON CONFLICT (email) DO NOTHING;

-- Its password (Better Auth's scrypt format, salt:key in hex), as the 'credential' account.
INSERT INTO ub.accounts (user_id, provider_id, account_id, password)
SELECT id, 'credential', id::text,
       'd6415aad6d07bd615d4f132f8d2c90e2:f52fafaff82338fd22f267a89b15af852888dd94f74eec2b8df5b91438bc8324a581e0b1e17d6534906f47e5fd6e81dcbf1840b5c7bf4a671524719dc66ba26f'
FROM ub.users WHERE email = 'admin@react.localhost'
ON CONFLICT (provider_id, account_id) DO NOTHING;

SELECT ub.grant_role(id, 'admin') FROM ub.users WHERE email = 'admin@react.localhost';
