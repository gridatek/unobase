-- Local only: the partner's admin (projects/accounts' local seed), an admin here: their copy here, as their first login makes it, with
-- the role. In production, once they have logged in: SELECT ub.grant_role(id, 'admin') FROM ub.users WHERE email = '…';
WITH made AS (
    INSERT INTO ub.users (name, email, email_verified, role) VALUES ('Partner admin', 'partner.admin@accounts.localhost', true, 'admin')
    ON CONFLICT (email) DO NOTHING RETURNING id
)
INSERT INTO ub.accounts (user_id, provider_id, account_id, updated_at)
SELECT id, 'external', '00000000-0000-4000-8000-000000000002', now() FROM made;
