-- Local only: the company's admin, who sees every project, and the shop's, who sees the shop only (projects/accounts'
-- local seeds): their copies here, as their first login makes them. In production, once they have logged in:
--   SELECT ub.grant_role(id, 'admin') FROM ub.users WHERE email = '…';
--   INSERT INTO public.project_admins SELECT 'shop', id FROM ub.users WHERE email = '…';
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

SELECT ub.grant_role(id, 'admin') FROM ub.users WHERE email = 'admin@accounts.localhost';

INSERT INTO public.project_admins (project_id, user_id)
SELECT 'shop', id FROM ub.users WHERE email = 'shop.admin@accounts.localhost'
ON CONFLICT DO NOTHING;
