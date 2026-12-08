-- Local only (UB_ENV=local): the company's admin, used by the E2E tests. Log in as admin@accounts.localhost with the
-- password correct-horse-battery. Never in staging or production.
INSERT INTO ub_auth.users (email, email_verified)
VALUES ('admin@accounts.localhost', true)
ON CONFLICT (email) DO NOTHING;

-- Its password (Better Auth's scrypt format, salt:key in hex), as the 'credential' account.
INSERT INTO ub_auth.accounts (user_id, provider_id, account_id, password)
SELECT id, 'credential', id::text,
       'd6415aad6d07bd615d4f132f8d2c90e2:f52fafaff82338fd22f267a89b15af852888dd94f74eec2b8df5b91438bc8324a581e0b1e17d6534906f47e5fd6e81dcbf1840b5c7bf4a671524719dc66ba26f'
FROM ub_auth.users WHERE email = 'admin@accounts.localhost'
ON CONFLICT (provider_id, account_id) DO NOTHING;

-- An admin of this login server (its users and their roles in the apps).
SELECT ub_auth.grant_role(id, 'admin') FROM ub_auth.users WHERE email = 'admin@accounts.localhost';
