-- Local only (UB_ENV=local): an admin account, for the admin pages (/admin), used by the E2E tests. Log in as
-- admin@dashboard.localhost with the password correct-horse-battery. Never in staging or production.
WITH made AS (
    INSERT INTO ub.users (name, email, email_verified) VALUES ('Admin', 'admin@dashboard.localhost', true)
    ON CONFLICT (email) DO NOTHING RETURNING id
)
-- Its password (Better Auth's scrypt format, salt:key in hex), as the 'credential' account.
INSERT INTO ub.accounts (user_id, provider_id, account_id, password, updated_at)
SELECT id, 'credential', id::text,
       'd6415aad6d07bd615d4f132f8d2c90e2:f52fafaff82338fd22f267a89b15af852888dd94f74eec2b8df5b91438bc8324a581e0b1e17d6534906f47e5fd6e81dcbf1840b5c7bf4a671524719dc66ba26f',
       now()
FROM made;

SELECT ub.grant_role(id, 'admin'), ub.grant_role(id, 'read_tables') FROM ub.users WHERE email = 'admin@dashboard.localhost';
