-- Local only: the company's admin (projects/accounts' local seed), an admin of the shop: their copy here, as their first login makes it, with
-- the role. In production, once they have logged in: SELECT ub.grant_role(id, 'admin') FROM ub.user WHERE email = '…';
WITH made AS (
    INSERT INTO ub.user (name, email, "emailVerified", role) VALUES ('Admin', 'admin@accounts.localhost', true, 'admin')
    ON CONFLICT (email) DO NOTHING RETURNING id
)
INSERT INTO ub.account ("userId", "providerId", "accountId", "updatedAt")
SELECT id, 'external', '00000000-0000-4000-8000-000000000001', now() FROM made;
