-- Local only (UB_ENV=local): the company's admin, used by the E2E tests. Log in as admin@accounts.localhost with the
-- password correct-horse-battery. Never in staging or production. A fixed id: the apps' own seeds know it (the shop's,
-- the helpdesk's).
WITH made AS (
    INSERT INTO ub.user (id, name, email, "emailVerified")
    VALUES ('00000000-0000-4000-8000-000000000001', 'Admin', 'admin@accounts.localhost', true)
    ON CONFLICT (email) DO NOTHING RETURNING id
)
-- Its password (Better Auth's scrypt format, salt:key in hex), as the 'credential' account.
INSERT INTO ub.account ("userId", "providerId", "accountId", password, "updatedAt")
SELECT id, 'credential', id::text,
       'd6415aad6d07bd615d4f132f8d2c90e2:f52fafaff82338fd22f267a89b15af852888dd94f74eec2b8df5b91438bc8324a581e0b1e17d6534906f47e5fd6e81dcbf1840b5c7bf4a671524719dc66ba26f',
       now()
FROM made;

-- An admin of this login server. In the apps, each app gives its own roles.
SELECT ub.grant_role(id, 'admin') FROM ub.user WHERE email = 'admin@accounts.localhost';
