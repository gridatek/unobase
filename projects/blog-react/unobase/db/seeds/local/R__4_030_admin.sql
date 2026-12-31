-- Local only: Grace, who adds the team's accounts, at /team. Log in as grace@blog.localhost with the password correct-horse-battery.
-- In production, once you have an account: SELECT ub.grant_role(id, 'admin') FROM ub.users WHERE email = '…';
WITH made AS (
    INSERT INTO ub.users (name, email, email_verified) VALUES ('Grace', 'grace@blog.localhost', true)
    ON CONFLICT (email) DO NOTHING RETURNING id
)
-- Her password (Better Auth's scrypt format, salt:key in hex), as the 'credential' account.
INSERT INTO ub.accounts (user_id, provider_id, account_id, password, updated_at)
SELECT id, 'credential', id::text,
       'd6415aad6d07bd615d4f132f8d2c90e2:f52fafaff82338fd22f267a89b15af852888dd94f74eec2b8df5b91438bc8324a581e0b1e17d6534906f47e5fd6e81dcbf1840b5c7bf4a671524719dc66ba26f',
       now()
FROM made;
SELECT ub.grant_role(id, 'admin') FROM ub.users WHERE email = 'grace@blog.localhost';
