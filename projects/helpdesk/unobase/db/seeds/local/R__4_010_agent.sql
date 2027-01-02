-- Local only: the company's admin (projects/accounts' local seed), an agent here: their copy here, as their first login makes it, with
-- the role. In production, once they have logged in: SELECT ub.grant_role(id, 'agent') FROM ub.users WHERE email = '…';
WITH made AS (
    INSERT INTO ub.users (name, email, email_verified, role) VALUES ('Admin', 'admin@accounts.localhost', true, 'agent')
    ON CONFLICT (email) DO NOTHING RETURNING id
)
INSERT INTO ub.accounts (user_id, provider_id, account_id, updated_at)
SELECT id, 'external', '00000000-0000-4000-8000-000000000001', now() FROM made;

-- An admin too, for its dashboard, with the rows of its tables (docs/features/admin.md, "The tables").
SELECT ub.grant_role(id, 'admin'), ub.grant_role(id, 'read_tables') FROM ub.users WHERE email = 'admin@accounts.localhost';
