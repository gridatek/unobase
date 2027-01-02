-- Local only: the company's admin and the shop's (projects/accounts' local seeds), both admins of the shop: their copies here, as their
-- first login makes them. In production, once they have logged in: SELECT ub.grant_role(id, 'admin') FROM ub.users WHERE email = '…';
WITH made AS (
    INSERT INTO ub.users (name, email, email_verified) VALUES
        ('Admin', 'admin@accounts.localhost', true),
        ('Shop admin', 'shop.admin@accounts.localhost', true)
    ON CONFLICT (email) DO NOTHING RETURNING id, email
)
INSERT INTO ub.accounts (user_id, provider_id, account_id, updated_at)
SELECT id, 'external',
       CASE email WHEN 'admin@accounts.localhost' THEN '00000000-0000-4000-8000-000000000001'
                  ELSE '00000000-0000-4000-8000-000000000003' END,
       now()
FROM made;

SELECT ub.grant_role(id, 'admin') FROM ub.users WHERE email IN ('admin@accounts.localhost', 'shop.admin@accounts.localhost');

-- The rows of the shop's tables too, in its dashboard (docs/features/admin.md, "The tables").
SELECT ub.grant_role(id, 'read_tables') FROM ub.users WHERE email = 'admin@accounts.localhost';
