-- Local only: Ada, who writes. Log in as ada@blog.localhost with the password correct-horse-battery.
-- In production, once she has an account: SELECT ub.grant_role(id, 'author') FROM ub.users WHERE email = '…';
WITH made AS (
    INSERT INTO ub.users (name, email, email_verified) VALUES ('Ada', 'ada@blog.localhost', true)
    ON CONFLICT (email) DO NOTHING RETURNING id
)
-- Her password (Better Auth's scrypt format, salt:key in hex), as the 'credential' account.
INSERT INTO ub.accounts (user_id, provider_id, account_id, password, updated_at)
SELECT id, 'credential', id::text,
       'd6415aad6d07bd615d4f132f8d2c90e2:f52fafaff82338fd22f267a89b15af852888dd94f74eec2b8df5b91438bc8324a581e0b1e17d6534906f47e5fd6e81dcbf1840b5c7bf4a671524719dc66ba26f',
       now()
FROM made;
SELECT ub.grant_role(id, 'author') FROM ub.users WHERE email = 'ada@blog.localhost';
