-- Local only (UB_ENV=local): the company's admin, used by the E2E tests. Log in as admin@accounts.localhost with the
-- password correct-horse-battery. Never in staging or production.
WITH made AS (
    INSERT INTO ub.user (name, email, "emailVerified") VALUES ('Admin', 'admin@accounts.localhost', true)
    ON CONFLICT (email) DO NOTHING RETURNING id
)
-- Its password (Better Auth's scrypt format, salt:key in hex), as the 'credential' account.
INSERT INTO ub.account ("userId", "providerId", "accountId", password, "updatedAt")
SELECT id, 'credential', id::text,
       'd6415aad6d07bd615d4f132f8d2c90e2:f52fafaff82338fd22f267a89b15af852888dd94f74eec2b8df5b91438bc8324a581e0b1e17d6534906f47e5fd6e81dcbf1840b5c7bf4a671524719dc66ba26f',
       now()
FROM made;

-- An admin of this login server (its users and their roles in the apps).
SELECT ub.grant_role(id, 'admin') FROM ub.user WHERE email = 'admin@accounts.localhost';
